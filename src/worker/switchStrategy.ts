// Cloud-worker rate-limit recovery. THE SPLIT this module implements: the worker DETECTS the limit
// (it is only observable as this session's own failed turn) and RESUMES the turn (only this session
// can re-issue it), while the MASTER decides which account comes next — it alone sees the whole
// roster and every worker's reports, so it alone can own selection and cooldown.
//
// Therefore NOTHING HERE PICKS AN ACCOUNT and nothing here refreshes a token. This module reports
// what the worker observed, asks for a replacement, and writes back whatever lease comes home.
import type { createLeaseClient, LeaseFailure } from "./leaseClient.ts"
import { log } from "../logger.ts"

// Derived from the client rather than restated: a change to that wire surface must be a COMPILE
// error here, not a silent divergence between two hand-kept copies of the same shape.
type LeaseClient = ReturnType<typeof createLeaseClient>

export type SwitchContext = {
  accountId: string
  // Quota headers as OBSERVED on the limit event, already narrowed to the telemetry whitelist by
  // the caller. Raw values, because only the master can interpret a reset instant against the pool.
  headers: Record<string, string>
  resetsAt?: number
}

export type SwitchStrategy = {
  // true ⇒ a replacement lease was WRITTEN, so the caller may resume its failed turn.
  onLimit(ctx: SwitchContext): Promise<boolean>
}

export type SwitchStrategyDeps = {
  client: LeaseClient
  // Narrower than accounts.ts's TokenWrite on purpose: access + expires and NO refresh slot, so a
  // worker cannot express a {kind:"full"} write here even by accident — the master is the only
  // holder of real refresh chains. MUST NOT REJECT: onLimit's contract is a boolean, and a
  // rejection would leave the caller's session neither resumed nor marked stalled.
  writeLease: (input: { access: string; expires: number }) => Promise<void>
  toast: (input: { variant: "warning" | "error"; message: string }) => void
  now?: () => number
}

// A table, not an if/else chain (accounts.ts's TOKEN_WRITERS rule): adding a LeaseFailure kind is a
// COMPILE error until someone decides what the user is told, rather than silently degrading to a
// generic message for a fault whose remedy is different.
const FAILURE_MESSAGE: Record<LeaseFailure["kind"], string> = {
  auth: "云端账号池拒绝了本机的 pool key，无法切号，请检查 tui.json 配置",
  "no-account": "云端账号池暂无可用账号，已停在当前账号，请稍后重试",
  unreachable: "连不上云端账号池，无法切号，请检查网络或 master 服务",
  "bad-response": "云端账号池返回了无法识别的响应，未切号",
}

export function createSwitchStrategy(deps: SwitchStrategyDeps): SwitchStrategy {
  const now = deps.now ?? Date.now

  return {
    async onLimit(ctx: SwitchContext): Promise<boolean> {
      // FIRST, and awaited: the master must know this account is spent BEFORE it answers the lease
      // below, or it may hand the very same account straight back. The report is best-effort BY
      // CONTRACT (leaseClient never retries and never throws across that boundary, it answers a
      // boolean), so this costs at most one bounded request — and its verdict is deliberately
      // ignored, because losing a data point must never cost the user a stalled session.
      await deps.client.reportRateLimit({ accountId: ctx.accountId, headers: ctx.headers, resetsAt: ctx.resetsAt })

      const outcome = await deps.client.lease({ reason: "ratelimit", currentAccountId: ctx.accountId })
      if (!outcome.ok) {
        log.warn("switch:lease-failed", { accountId: ctx.accountId, failure: outcome.failure.kind })
        deps.toast({ variant: "error", message: FAILURE_MESSAGE[outcome.failure.kind] })
        return false
      }

      const { lease } = outcome
      // An already-dead lease is WORSE than the spent one we hold: writing it swaps a recoverable
      // state (quota will reset) for an immediately broken login. Refuse and keep what we have.
      if (lease.expiresAt <= now()) {
        log.warn("switch:lease-stale", { accountId: lease.accountId, expiresAt: lease.expiresAt })
        deps.toast({ variant: "error", message: "云端账号池下发的凭据已过期，未写入，请稍后重试" })
        return false
      }

      await deps.writeLease({ access: lease.access, expires: lease.expiresAt })
      // Never the access token itself — it is a live credential.
      log.info("switch:leased", { from: ctx.accountId, to: lease.accountId, expiresAt: lease.expiresAt })
      deps.toast({ variant: "warning", message: `当前账号额度已满，已切到云端账号「${lease.accountId}」并自动重试` })
      return true
    },
  }
}
