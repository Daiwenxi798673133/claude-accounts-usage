import { expect, test } from "bun:test"
import type { StoredAccount } from "./accounts.ts"
import type { OpenaiUsage } from "./openai-usage.ts"
import {
  clampSelection,
  initialPageSelection,
  moveSelection,
  openaiRows,
  panelPages,
  selectedIndex,
  unattributedOpenaiUsage,
} from "./panel-model.ts"

function gpt(id: string, extra: Partial<StoredAccount> = {}): StoredAccount {
  return { id: `openai:${id}`, label: `ChatGPT ${id}`, refresh: `r-${id}`, provider: "openai", accountId: id, ...extra }
}

function claude(id: string): StoredAccount {
  return { id, label: `Claude ${id}`, refresh: `r-${id}` }
}

const plus: OpenaiUsage = {
  email: "a@example.com",
  planType: "plus",
  windows: [
    { label: "5h", utilization: 42 },
    { label: "7d", utilization: 8 },
  ],
}

test("U1:只有占着 slot 的账号显示真实额度,其余一律额度未知", () => {
  const rows = openaiRows({
    accounts: [gpt("a"), gpt("b"), gpt("c")],
    activeId: "openai:b",
    usage: plus,
    loading: false,
  })
  expect(rows.map((row) => row.active)).toEqual([false, true, false])
  expect(rows[1].state).toEqual({ kind: "windows", windows: plus.windows })
  expect(rows[0].state).toEqual({ kind: "unknown", reason: "not-in-slot" })
  expect(rows[2].state).toEqual({ kind: "unknown", reason: "not-in-slot" })
})

// windows 是动态长度:go 套餐只回一个 30 天窗口,不能按 Anthropic 的 5h/7d 补齐成两行。
test("U2:go 套餐只有一个 30d 窗口 → 只出一个窗口,不补第二个", () => {
  const go: OpenaiUsage = { planType: "go", windows: [{ label: "30d", utilization: 12 }] }
  const [row] = openaiRows({ accounts: [gpt("a")], activeId: "openai:a", usage: go, loading: false })
  expect(row.state).toEqual({ kind: "windows", windows: [{ label: "30d", utilization: 12 }] })
})

// D1 的底线:没有数字就是没有数字,空数组不许被当成"用了 0%"。
test("U3:windows 为空数组 → 零个窗口,绝不渲染成 0%", () => {
  const [row] = openaiRows({ accounts: [gpt("a")], activeId: "openai:a", usage: { windows: [] }, loading: false })
  expect(row.state).toEqual({ kind: "windows", windows: [] })
})

test("U4:非活跃账号被标记 needsReauth → 显示需重新登录,而不是额度未知", () => {
  const rows = openaiRows({
    accounts: [gpt("a", { needsReauth: true }), gpt("b")],
    activeId: "openai:b",
    usage: plus,
    loading: false,
  })
  expect(rows[0].state).toEqual({ kind: "needs-reauth" })
})

test("U5:活跃账号 401/403 → needs-reauth;活跃账号报错 → 原样带出错误文案", () => {
  const reauth = openaiRows({
    accounts: [gpt("a")],
    activeId: "openai:a",
    usage: { windows: [], needsReauth: true },
    loading: false,
  })
  expect(reauth[0].state).toEqual({ kind: "needs-reauth" })
  const failed = openaiRows({
    accounts: [gpt("a")],
    activeId: "openai:a",
    usage: { windows: [], error: "用量请求失败 (500)" },
    loading: false,
  })
  expect(failed[0].state).toEqual({ kind: "error", message: "用量请求失败 (500)" })
})

// 未知要按成因分开:正在拉取是"加载中",拉完仍然没有才是"额度未知",
// 而且此时提示语不能说"切换到该账号后可见"——用户已经在这个账号上了。
test("U6:活跃账号拉取中 → loading;拉完仍无数据 → unknown/no-live-data", () => {
  const loading = openaiRows({ accounts: [gpt("a")], activeId: "openai:a", usage: undefined, loading: true })
  expect(loading[0].state).toEqual({ kind: "loading" })
  const settled = openaiRows({ accounts: [gpt("a")], activeId: "openai:a", usage: undefined, loading: false })
  expect(settled[0].state).toEqual({ kind: "unknown", reason: "no-live-data" })
})

test("U7:openaiActiveId 被清空 → 没有任何一行是 In Use,全部额度未知", () => {
  const rows = openaiRows({ accounts: [gpt("a"), gpt("b")], activeId: undefined, usage: plus, loading: false })
  expect(rows.every((row) => !row.active)).toBe(true)
  expect(rows.map((row) => row.state)).toEqual([
    { kind: "unknown", reason: "not-in-slot" },
    { kind: "unknown", reason: "not-in-slot" },
  ])
})

test("U8:slot 里是无法归属的 ChatGPT 凭据 → 保留只读实时额度块", () => {
  expect(unattributedOpenaiUsage({ accounts: [gpt("a")], activeId: undefined, usage: plus })).toBe(plus)
  expect(unattributedOpenaiUsage({ accounts: [], activeId: undefined, usage: plus })).toBe(plus)
})

test("U9:slot 占用者已被收录 → 不再额外渲染只读块;没有实时数据也不渲染", () => {
  expect(unattributedOpenaiUsage({ accounts: [gpt("a")], activeId: "openai:a", usage: plus })).toBeUndefined()
  expect(unattributedOpenaiUsage({ accounts: [], activeId: undefined, usage: undefined })).toBeUndefined()
})

test("U10:页签列表 —— 只有 Claude / 只有 ChatGPT / 两者都有", () => {
  expect(panelPages({ claude: 2, chatgpt: 0 })).toEqual(["claude"])
  expect(panelPages({ claude: 0, chatgpt: 3 })).toEqual(["chatgpt"])
  expect(panelPages({ claude: 1, chatgpt: 1 })).toEqual(["claude", "chatgpt"])
})

// 初始页恒为 pages[0],所以"只有 ChatGPT 账号"的用户不能被丢在空的 Claude 页上。
test("U11:初始页永远落在有内容的一页", () => {
  expect(panelPages({ claude: 0, chatgpt: 3 })[0]).toBe("chatgpt")
  expect(panelPages({ claude: 2, chatgpt: 3 })[0]).toBe("claude")
  expect(panelPages({ claude: 0, chatgpt: 0 })).toHaveLength(1)
})

test("U12:两页选中项相互独立,动一页不动另一页", () => {
  const start = initialPageSelection({ claude: [claude("c1"), claude("c2")], chatgpt: [gpt("a"), gpt("b"), gpt("c")] })
  const moved = moveSelection(start, "chatgpt", 2, 3)
  expect(selectedIndex(moved, "chatgpt", 3)).toBe(2)
  expect(selectedIndex(moved, "claude", 2)).toBe(0)
  const back = moveSelection(moved, "claude", 1, 2)
  expect(selectedIndex(back, "claude", 2)).toBe(1)
  expect(selectedIndex(back, "chatgpt", 3)).toBe(2)
})

test("U13:列表变短后选中项被夹住,空列表夹成 0", () => {
  expect(clampSelection(5, 3)).toBe(2)
  expect(clampSelection(-1, 3)).toBe(0)
  expect(clampSelection(4, 0)).toBe(0)
  const selection = moveSelection(initialPageSelection({ claude: [], chatgpt: [gpt("a"), gpt("b"), gpt("c")] }), "chatgpt", 2, 3)
  expect(selectedIndex(selection, "chatgpt", 1)).toBe(0)
  expect(selectedIndex(selection, "chatgpt", 0)).toBe(0)
})

// 删空一页不能顺手把另一页的光标带走:另一页的行还在,选中项必须原地不动。
test("U14:删掉 ChatGPT 页最后一行 → Claude 页的选中项不受影响", () => {
  const start = initialPageSelection({ claude: [claude("c1"), claude("c2"), claude("c3")], chatgpt: [gpt("a")] })
  const onThird = moveSelection(start, "claude", 2, 3)
  const afterDelete = moveSelection(onThird, "chatgpt", 0, 0)
  expect(selectedIndex(afterDelete, "claude", 3)).toBe(2)
  expect(selectedIndex(afterDelete, "chatgpt", 0)).toBe(0)
})

test("U15:各页初始选中项落在各自的当前账号上,没有当前账号则落在第 0 行", () => {
  const selection = initialPageSelection({
    claude: [claude("c1"), claude("c2")],
    claudeActiveId: "c2",
    chatgpt: [gpt("a"), gpt("b"), gpt("c")],
    chatgptActiveId: "openai:c",
  })
  expect(selectedIndex(selection, "claude", 2)).toBe(1)
  expect(selectedIndex(selection, "chatgpt", 3)).toBe(2)
  const noActive = initialPageSelection({ claude: [claude("c1")], chatgpt: [gpt("a"), gpt("b")] })
  expect(selectedIndex(noActive, "chatgpt", 2)).toBe(0)
})
