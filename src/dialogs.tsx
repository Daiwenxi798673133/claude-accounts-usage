/** @jsxImportSource @opentui/solid */
import { createMemo, createSignal, For, Show } from "solid-js"
import { useKeyboard } from "@opentui/solid"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { StoredAccount } from "./accounts.ts"
import { NEEDS_REAUTH_ERROR, type AccountUsage, type UsageResponse, type UsageWindow } from "./usage.ts"
import type { OpenaiUsage } from "./openai-usage.ts"

export type UsageState = {
  loading: boolean
  results: AccountUsage[]
  updatedAt?: number
  error?: string
  openai?: OpenaiUsage
}

function bar(util: number, width = 18): string {
  const pct = Math.max(0, Math.min(100, util))
  const fill = Math.round((pct / 100) * width)
  return `[${"#".repeat(fill)}${"-".repeat(width - fill)}]`
}

function percent(util: number): string {
  return `${Math.round(util)}%`
}

function tone(api: TuiPluginApi, util: number) {
  const theme = api.theme.current
  if (util >= 85) return theme.error
  if (util >= 60) return theme.warning
  return theme.success
}

function resetIn(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return "now"
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.floor((ms % 3_600_000) / 60_000)
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

function clockTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
}

// What the CURRENT conversation is actually routed to, which the account rows cannot show:
// their "In Use" marker only tracks which Claude token sits in the anthropic auth slot, so
// on a ChatGPT turn the panel would otherwise still read as if Claude were in play.
function currentConversation(api: TuiPluginApi): string | undefined {
  const route = api.route?.current
  if (!route || route.name !== "session") return undefined
  const sessionID = (route.params as { sessionID?: string } | undefined)?.sessionID
  if (!sessionID) return undefined
  try {
    const messages = api.state.session.messages(sessionID)
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (message.role === "assistant") return `${message.providerID} / ${message.modelID}`
    }
  } catch {
    // Rendered inline, so a state lookup that throws would take the whole panel down;
    // this line is a nicety and an omitted one beats a dialog that will not open.
  }
  return undefined
}

function WindowRow(props: { api: TuiPluginApi; name: string; win?: UsageWindow | null }) {
  const theme = () => props.api.theme.current
  return (
    <Show when={props.win}>
      {(win) => (
        <box flexDirection="row" gap={1}>
          <text fg={theme().textMuted}>{props.name.padEnd(6)}</text>
          <text fg={tone(props.api, win().utilization)}>
            {bar(win().utilization)} {percent(win().utilization)}
          </text>
          <Show when={win().resets_at}>
            <text fg={theme().textMuted}>重置 {resetIn(win().resets_at!)}</text>
          </Show>
        </box>
      )}
    </Show>
  )
}

// Per-model weekly windows (e.g. "Fable"); replaces the old Opus/Sonnet row now null.
function ModelWindowRows(props: { api: TuiPluginApi; usage: () => UsageResponse }) {
  return (
    <For each={props.usage().scoped ?? []}>{(win) => <WindowRow api={props.api} name={win.label} win={win} />}</For>
  )
}

function AccountRow(props: {
  api: TuiPluginApi
  account: StoredAccount
  activeId?: string
  usage?: AccountUsage
  selected: boolean
  loading: boolean
  pendingDelete: boolean
}) {
  const theme = () => props.api.theme.current
  const isActive = () => props.account.id === props.activeId
  return (
    <box flexDirection="column">
      <box flexDirection="row" justifyContent="space-between" gap={1}>
        <box flexDirection="row" gap={1}>
          <text fg={props.selected ? theme().primary : theme().textMuted}>{props.selected ? "▶" : " "}</text>
          <text fg={props.selected ? theme().primary : theme().text}>
            {isActive() ? "●" : "○"} {props.account.label}
            {isActive() ? " In Use" : ""}
          </text>
          <Show when={props.pendingDelete}>
            <text fg={theme().error}>确认删除? 再按 d · 其他键取消</text>
          </Show>
        </box>
        <Show when={props.account.excluded}>
          <text fg="#22D3EE">不自动切</text>
        </Show>
      </box>
      <box flexDirection="column" paddingLeft={4}>
        <Show when={props.usage?.error && props.usage?.error !== NEEDS_REAUTH_ERROR}>
          <text fg={theme().error}>{props.usage?.error}</text>
        </Show>
        <Show when={props.usage?.needsReauth || props.usage?.error === NEEDS_REAUTH_ERROR}>
          <text fg={theme().warning}>需重新登录 (enter 重试刷新)</text>
        </Show>
        <Show when={props.usage?.usage}>
          {(usage) => (
            <box flexDirection="column">
              <WindowRow api={props.api} name="5h" win={usage().five_hour} />
              <WindowRow api={props.api} name="7d" win={usage().seven_day} />
              <ModelWindowRows api={props.api} usage={usage} />
            </box>
          )}
        </Show>
        <Show when={props.usage?.pending === "waiting-refresh"}>
          <text fg={theme().textMuted}>等待 token 刷新…</text>
        </Show>
        <Show when={props.usage?.pending === "refreshing"}>
          <text fg={theme().textMuted}>刷新中…</text>
        </Show>
        <Show when={props.loading && !props.usage?.usage && !props.usage?.error && !props.usage?.pending}>
          <text fg={theme().textMuted}>加载中…</text>
        </Show>
      </box>
    </box>
  )
}

function OpenaiSection(props: { api: TuiPluginApi; usage: OpenaiUsage }) {
  const theme = () => props.api.theme.current
  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={1}>
        <text fg={theme().text}>{props.usage.email ?? "已登录"}</text>
        <Show when={props.usage.planType}>
          <text fg={theme().textMuted}>{props.usage.planType}</text>
        </Show>
      </box>
      <box flexDirection="column" paddingLeft={4}>
        <Show when={props.usage.needsReauth}>
          <text fg={theme().warning}>需重新登录(用 opencode auth login 重新登录 OpenAI)</text>
        </Show>
        <Show when={props.usage.error}>
          <text fg={theme().error}>{props.usage.error}</text>
        </Show>
        <For each={props.usage.windows}>{(win) => <WindowRow api={props.api} name={win.label} win={win} />}</For>
      </box>
    </box>
  )
}

function AccountsPanel(props: {
  api: TuiPluginApi
  accounts: StoredAccount[]
  activeId?: string
  state: () => UsageState
  onSwitch: (id: string) => void
  onDelete: (id: string) => void
  onToggleExclude: (id: string, next: boolean) => void
}) {
  const api = props.api
  const theme = () => api.theme.current
  const [accounts, setAccounts] = createSignal(props.accounts)
  const start = props.accounts.findIndex((account) => account.id === props.activeId)
  const [index, setIndex] = createSignal(start < 0 ? 0 : start)
  const [pendingDelete, setPendingDelete] = createSignal(false)
  const [tab, setTab] = createSignal(0)

  const tabs = createMemo(() => (props.state().openai ? ["Claude", "ChatGPT"] : ["Claude"]))
  // The ChatGPT tab appears only once its usage resolves, so clamp rather than read a tab
  // index that can outlive the tab it pointed at.
  const activeTab = createMemo(() => Math.min(tab(), tabs().length - 1))
  const onClaudeTab = () => activeTab() === 0

  const usageById = createMemo(() => {
    const map = new Map<string, AccountUsage>()
    for (const result of props.state().results) map.set(result.id, result)
    return map
  })

  function move(delta: number): void {
    setPendingDelete(false)
    setIndex((i) => Math.max(0, Math.min(accounts().length - 1, i + delta)))
  }

  function confirm(): void {
    const account = accounts()[index()]
    if (!account) return
    api.ui.dialog.clear()
    props.onSwitch(account.id)
  }

  function requestDelete(): void {
    const account = accounts()[index()]
    if (!account) return
    if (account.id === props.activeId) {
      api.ui.toast({ variant: "warning", message: "无法删除当前账号(会被自动重新收录)" })
      return
    }
    setPendingDelete(true)
  }

  function performDelete(): void {
    const account = accounts()[index()]
    setPendingDelete(false)
    if (!account || account.id === props.activeId) return
    props.onDelete(account.id)
    const next = accounts().filter((item) => item.id !== account.id)
    if (next.length === 0) {
      api.ui.dialog.clear()
      return
    }
    setAccounts(next)
    setIndex((i) => Math.min(i, next.length - 1))
  }

  useKeyboard((evt) => {
    if (evt.name === "tab" || evt.name === "right" || evt.name === "l") {
      evt.preventDefault()
      evt.stopPropagation()
      setPendingDelete(false)
      setTab((t) => (t + 1) % tabs().length)
      return
    }
    if (evt.name === "left" || evt.name === "h") {
      evt.preventDefault()
      evt.stopPropagation()
      setPendingDelete(false)
      setTab((t) => (t + tabs().length - 1) % tabs().length)
      return
    }
    // Account actions belong to the Claude tab only; the ChatGPT tab is read-only, so
    // letting enter/d/m through there would act on an invisible Claude selection.
    if (!onClaudeTab()) return
    if (evt.name === "d") {
      evt.preventDefault()
      evt.stopPropagation()
      if (pendingDelete()) performDelete()
      else requestDelete()
      return
    }
    if (evt.name === "return") {
      evt.preventDefault()
      evt.stopPropagation()
      setPendingDelete(false)
      confirm()
      return
    }
    if (evt.name === "up" || evt.name === "k") {
      evt.preventDefault()
      evt.stopPropagation()
      move(-1)
      return
    }
    if (evt.name === "down" || evt.name === "j") {
      evt.preventDefault()
      evt.stopPropagation()
      move(1)
      return
    }
    if (evt.name === "m") {
      evt.preventDefault()
      evt.stopPropagation()
      setPendingDelete(false)
      const account = accounts()[index()]
      if (!account) return
      const next = !account.excluded
      props.onToggleExclude(account.id, next)
      setAccounts((list) => list.map((item) => (item.id === account.id ? { ...item, excluded: next } : item)))
      return
    }
    setPendingDelete(false)
  })

  return (
    <box paddingTop={1} paddingBottom={1} paddingLeft={2} paddingRight={2} gap={1} flexDirection="column">
      <box flexDirection="row" gap={2}>
        <For each={tabs()}>
          {(label, i) => {
            const on = () => activeTab() === i()
            return <text fg={on() ? theme().primary : theme().textMuted}>{on() ? <b>{label}</b> : label}</text>
          }}
        </For>
      </box>
      <Show when={currentConversation(api)}>
        {(current) => (
          <box flexDirection="row" gap={1}>
            <text fg={theme().textMuted}>当前对话</text>
            <text fg={theme().text}>{current()}</text>
          </box>
        )}
      </Show>
      <Show when={onClaudeTab()}>
        <For each={accounts()}>
          {(account, i) => (
            <AccountRow
              api={api}
              account={account}
              activeId={props.activeId}
              usage={usageById().get(account.id)}
              selected={i() === index()}
              loading={props.state().loading}
              pendingDelete={pendingDelete() && i() === index()}
            />
          )}
        </For>
      </Show>
      <Show when={!onClaudeTab()}>
        <Show when={props.state().openai}>{(usage) => <OpenaiSection api={api} usage={usage()} />}</Show>
      </Show>
      <Show when={props.state().error}>
        <text fg={theme().error}>{props.state().error}</text>
      </Show>
      <box flexDirection="row" justifyContent="space-between" gap={2}>
        <text fg={theme().textMuted}>
          {onClaudeTab() ? "↑↓ 选择 · enter 切换 · m 不自动切 · d 删除" : "仅展示,暂不支持切号"}
          {tabs().length > 1 ? " · tab 切页" : ""} · esc 关闭
        </text>
        <Show when={props.state().updatedAt}>
          <text fg={theme().textMuted}>更新于 {clockTime(props.state().updatedAt!)}</text>
        </Show>
      </box>
    </box>
  )
}

function recoverIn(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`
}

export function openExhaustedAlert(api: TuiPluginApi, soonestMs?: number): void {
  const message =
    soonestMs === undefined
      ? "所有账号都已达额度上限"
      : `所有账号都已达额度上限，约 ${recoverIn(soonestMs)} 后恢复，届时将自动续接`
  const Alert = api.ui.DialogAlert
  api.ui.dialog.setSize("medium")
  api.ui.dialog.replace(() => <Alert title="额度已满" message={message} onConfirm={() => api.ui.dialog.clear()} />)
}

export function openUsageDialog(
  api: TuiPluginApi,
  accounts: StoredAccount[],
  activeId: string | undefined,
  state: () => UsageState,
  onSwitch: (id: string) => void | Promise<void>,
  onDelete: (id: string) => void | Promise<void>,
  onToggleExclude: (id: string, next: boolean) => void | Promise<void>,
): void {
  api.ui.dialog.setSize("medium")
  api.ui.dialog.replace(() => (
    <AccountsPanel
      api={api}
      accounts={accounts}
      activeId={activeId}
      state={state}
      onSwitch={(id) => void onSwitch(id)}
      onDelete={(id) => void onDelete(id)}
      onToggleExclude={(id, next) => void onToggleExclude(id, next)}
    />
  ))
}
