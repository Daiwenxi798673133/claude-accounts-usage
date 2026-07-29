import { createSignal } from "solid-js"
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { accountsOf, loadAccounts, removeAccount, setAccountExcluded } from "./src/accounts.ts"
import { autoCapture, collectAllUsage, retryFlaggedRefresh, switchToAccount } from "./src/usage.ts"
import { fetchOpenaiUsage } from "./src/openai-usage.ts"
import { installAutoSwitch } from "./src/autoswitch.ts"
import { installTokenKeeper } from "./src/keeper.ts"
import { initLogger, log } from "./src/logger.ts"
import { openUsageDialog, type UsageState } from "./src/dialogs.tsx"
import { aggregate, loadRows, type RawRow, type TimeRange } from "./src/stats.ts"
import { openStatsDialog, type StatsState } from "./src/stats-dialog.tsx"

const ID = "claude-accounts-usage"

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const tui: TuiPlugin = async (api) => {
  initLogger(api.client)
  const [state, setState] = createSignal<UsageState>({ loading: false, results: [] })
  const [statsState, setStatsState] = createSignal<StatsState>({ loading: false })

  const autoSwitch = installAutoSwitch(api)
  api.lifecycle.onDispose(autoSwitch.dispose)

  const keeper = installTokenKeeper(autoSwitch.isSessionRunning)
  api.lifecycle.onDispose(keeper.dispose)

  let statsRows: RawRow[] | undefined
  let statsSeq = 0
  const reloadStats = async (range: TimeRange) => {
    if (statsRows) {
      try {
        setStatsState({ loading: false, data: aggregate(statsRows, range) })
      } catch (error) {
        log.warn("tui:stats-aggregate-fail", { error: message(error) })
        setStatsState({ loading: false, error: message(error) })
      }
      return
    }
    const seq = ++statsSeq
    setStatsState({ loading: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    try {
      const rows = loadRows()
      statsRows = rows
      if (seq === statsSeq) setStatsState({ loading: false, data: aggregate(rows, range) })
    } catch (error) {
      log.warn("tui:stats-load-fail", { error: message(error) })
      if (seq === statsSeq) setStatsState({ loading: false, error: message(error) })
    }
  }

  const refreshUsage = async () => {
    // Kicked off first and awaited last so the ChatGPT call overlaps the Claude collect
    // instead of delaying the panel; its failures stay inside its own result object.
    const openaiPending = fetchOpenaiUsage().catch((error) => {
      log.warn("tui:openai-usage-fail", { error: message(error) })
      return undefined
    })
    try {
      await autoCapture()
      const { results } = await collectAllUsage({
        isSessionRunning: autoSwitch.isSessionRunning,
        onPartial: (results) => setState((prev) => ({ ...prev, loading: true, results, updatedAt: Date.now(), error: undefined })),
      })
      autoSwitch.setUsageCache(results)
      setState((prev) => ({ ...prev, loading: false, results, updatedAt: Date.now(), error: undefined }))
    } catch (error) {
      log.warn("tui:refresh-usage-fail", { error: message(error) })
      setState((prev) => ({ ...prev, loading: false, results: prev.results, updatedAt: undefined, error: message(error) }))
    }
    const openai = await openaiPending
    setState((prev) => ({ ...prev, openai }))
  }

  void autoCapture().catch((e) => log.debug("tui:autocapture-fail", { error: message(e) }))

  const command = api.command
  if (!command) {
    log.error("tui:no-command-api")
    api.ui.toast({ variant: "error", message: "当前 OpenCode 不支持命令注册 API,请更新 OpenCode" })
    return
  }

  command.register(() => [
    {
      title: "Claude: 查看账号用量并切换",
      value: `${ID}.usage`,
      category: "Claude",
      slash: { name: "usage" },
      onSelect: async () => {
        await autoCapture().catch((e) => log.debug("tui:autocapture-fail", { error: message(e) }))
        const file = await loadAccounts()
        // INV-P1: this list is the Claude page's rows, and its enter key calls switchToAccount —
        // the anthropic-slot writer. A ChatGPT record reaching it would put an OpenAI refresh token
        // in auth.json's `anthropic` entry. The ChatGPT page renders from its own fetchOpenaiUsage
        // result and stays read-only, so it needs nothing from here.
        const claudeAccounts = accountsOf(file, "anthropic")
        log.info("tui:usage-open", { accounts: claudeAccounts.length })
        if (claudeAccounts.length === 0) {
          api.ui.toast({ variant: "warning", message: "没有账号。请先用 ex-machina 登录 Claude" })
          return
        }
        setState((prev) => ({ ...prev, loading: true, error: undefined }))
        openUsageDialog(
          api,
          claudeAccounts,
          file.activeId,
          state,
          async (id) => {
            try {
              const current = await loadAccounts()
              const target = current.accounts.find((account) => account.id === id)
              if (target?.needsReauth) {
                try {
                  await retryFlaggedRefresh(id)
                  log.info("tui:retry-reauth-ok", { id })
                } catch (error) {
                  log.warn("tui:retry-reauth-fail", { id, error: message(error) })
                  api.ui.toast({ variant: "error", message: `该账号需重新登录,请用 ex-machina 重新登录后再切换` })
                  return
                }
              }
              const account = await switchToAccount(id, "anthropic")
              log.info("tui:switch-ok", { id })
              api.ui.toast({ variant: "success", message: `已切换到 ${account.label},下次对话生效` })
            } catch (error) {
              log.warn("tui:switch-fail", { id, error: message(error) })
              api.ui.toast({ variant: "error", message: `切换失败: ${message(error)}` })
            }
          },
          async (id) => {
            try {
              const removed = await removeAccount(id)
              log.info("tui:remove-ok", { id })
              if (removed) api.ui.toast({ variant: "success", message: `已删除账号 ${removed.label}` })
              void refreshUsage()
            } catch (error) {
              log.warn("tui:remove-fail", { id, error: message(error) })
              api.ui.toast({ variant: "error", message: `删除失败: ${message(error)}` })
            }
          },
          async (id, next) => {
            try {
              await setAccountExcluded(id, next)
              api.ui.toast({ variant: "success", message: next ? "已标记,不参与自动切号" : "已取消标记" })
            } catch (error) {
              api.ui.toast({ variant: "error", message: `标记失败: ${message(error)}` })
            }
          },
        )
        void refreshUsage()
      },
    },
    {
      title: "Claude: 查看 OpenCode 用量统计",
      value: `${ID}.stats`,
      category: "Claude",
      slash: { name: "stats" },
      onSelect: async () => {
        log.info("tui:stats-open")
        statsRows = undefined
        setStatsState({ loading: true })
        openStatsDialog(api, statsState, (range) => void reloadStats(range))
        await reloadStats("all")
      },
    },
  ])
}

const plugin: TuiPluginModule & { id: string } = { id: ID, tui }

export default plugin
