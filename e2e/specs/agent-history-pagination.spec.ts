import { test, expect } from "@playwright/test";
import { DB } from "../../apps/server/src/db";
import { account, environment, environmentRoutes } from "../workspace-fixture";
import { nativeAgent, agentPanel } from "../agent-fixture";

test.use({ serviceWorkers: "block" });
for (const layout of ["light", "dark", "mobile"] as const) {
  test(`saved dialogue survives a diagnostic flood with independent pagination (${layout})`, async ({ page, context }, info) => {
    await account(context);
    await environmentRoutes(page, [environment()]);
    await page.setViewportSize({ width: layout === "mobile" ? 390 : 1440, height: 900 });
    await page.addInitScript(mode => localStorage.setItem("cortex-theme", JSON.stringify({ state: { mode, accent: "forest" }, version: 0 })), layout === "dark" ? "dark" : "light");
    // account() validates this is the isolated test database, never production.
    const db = new DB(process.env.AXIS_E2E_DATA_DIR!);
    const row = { ...nativeAgent(crypto.randomUUID(), "保留历史对话的 Agent"), state: "failed", error: "连接中断，但历史仍可读取" };
    try {
      const token = (await context.cookies()).find(c => c.name === "cortex_session")!.value;
      const owner = db.getSession(token)!.user_id;
      db.saveAgentRecord(owner, row);
      const append = (kind: "assistant" | "terminal", text: string) => {
        const event = db.appendAgentEvent(owner, { agentId: row.id, kind, text, createdAt: Date.now() });
        db.agentRuntime.project(owner, event);
      };
      for (let i = 0; i < 120; i++) append("assistant", `已保存回复 ${i}`);
      for (let i = 0; i < 250; i++) append("terminal", `诊断 ${i}: failed to refresh available models: request timed out`);
    } finally { db.close(); }
    await page.goto(`/work/agents/${row.id}`);
    const panel = agentPanel(page);
    await expect(panel.getByText("已保存回复 119", { exact: true })).toBeVisible();
    await expect(panel.getByText("准备就绪后，对话和工作进展会显示在这里。", { exact: true })).toHaveCount(0);
    await panel.locator("summary").filter({ hasText: "诊断记录 · 100 条" }).click();
    const moreLogs = panel.getByRole("button", { name: "加载更早的诊断记录", exact: true });
    await moreLogs.click();
    await expect(panel.locator("summary").filter({ hasText: "诊断记录 · 200 条" })).toBeVisible();
    await panel.getByRole("button", { name: "加载更早的消息", exact: true }).click();
    await expect(panel.getByText("已保存回复 0", { exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "加载更早的消息", exact: true })).toHaveCount(0);
    await moreLogs.click();
    await expect(moreLogs).toHaveCount(0);
    await panel.locator("summary").filter({ hasText: "模型列表连接超时" }).click();
    await expect(panel.locator("pre")).toHaveCount(250);
    await expect(panel.locator("pre").first()).toContainText("诊断 0:");
    await expect(panel.getByText("已保存回复 119", { exact: true })).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await panel.locator("summary").filter({ hasText: "模型列表连接超时" }).click();
    await panel.getByText("已保存回复 119", { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`history-${layout}.png`) });
  });
}
