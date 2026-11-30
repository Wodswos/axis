import { test, expect } from '@playwright/test';
import { account, choose, config, tasks, environment, environmentRoutes } from '../workspace-fixture';
import { nativeAgent, agentEvent, agentRoutes } from '../agent-fixture';
import { applyConversationEvent } from '../../apps/web/src/features/work/conversation';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });

test('remote repository suggestions support keyboard, IME, refs, outside dismissal and manual entry', async ({ page, context }, info) => {
  await account(context);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/settings');
  await page.getByPlaceholder('名称,如 A100 训练机').fill('路径主机');
  await page.getByPlaceholder('user@host[:port]').fill('fixture@host.invalid');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByText('路径主机', { exact: true })).toBeVisible();
  const queries: string[] = [];
  await page.route('**/api/servers/*/paths?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path')!; queries.push(path);
    return route.fulfill({ json: { data: { directory: '/home/fixture', entries: [{ path: '/home/fixture/中文仓库', name: '中文仓库', repository: true }], truncated: false } } });
  });
  await page.route('**/api/servers/*/repository?*', route => route.fulfill({ json: { data: { valid: true, branch: 'develop', refs: ['develop', 'release/v2'] } } }));
  await page.goto('/workspaces');
  await page.getByRole('button', { name: '创建模板', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '创建 Workspace 模板', exact: true });
  await dialog.getByLabel('Workspace 模板名称').fill('提示测试');
  await choose(page, dialog, '控制主机', '路径主机');
  await expect(dialog.getByRole('combobox', { name: '控制主机', exact: true })).toBeFocused();
  const local = dialog.getByRole('combobox', { name: '本地仓库路径', exact: true });
  await local.fill('~/');
  await expect(page.getByRole('option', { name: '中文仓库/ Git 仓库' })).toBeVisible();
  await local.press('ArrowDown'); await local.press('Enter');
  await expect(local).toHaveValue('/home/fixture/中文仓库');
  await expect(page.getByText('Git 仓库 · 当前分支 develop', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '使用当前分支 develop', exact: true }).click();
  await expect(dialog.getByLabel('基准分支或版本')).toHaveValue('develop');
  await expect(dialog.getByLabel('PR 目标分支')).toHaveValue('develop');
  await local.focus(); await local.dispatchEvent('compositionstart'); await local.fill('/home/fixture/输入中');
  const count = queries.length; await page.waitForTimeout(450); expect(queries.length).toBe(count);
  await local.dispatchEvent('compositionend');
  await expect.poll(() => queries.at(-1)).toBe('/home/fixture/输入中');
  await dialog.getByLabel('Workspace 模板名称').click();
  await expect(page.getByRole('listbox', { name: '远端路径建议' })).toBeHidden();
  await local.fill('/home/fixture/中文仓库');
  await local.press('Escape');
  await expect(dialog).toBeVisible();
  await local.click();
  await expect(page.getByRole('option', { name: '中文仓库/ Git 仓库' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('remote-paths-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await local.click();
  await expect(page.getByRole('option', { name: '中文仓库/ Git 仓库' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('remote-paths-mobile.png') });
  expect(errors).toEqual([]);
});

test('Workspace destroy requires Agent and temporary-data confirmation and keeps failures in the dialog', async ({ page, context }, info) => {
  await account(context);
  const value = { ...environment(), name: '待销毁环境', config: { ...config, runtime: 'docker', storage: 'ephemeral' }, storage: { kind: 'ephemeral', mountRoot: '/workspace', managed: true } };
  await environmentRoutes(page, [value]);
  const requests: any[] = [];
  await page.route('**/api/workspace-environments/*/cleanup-plan', route => route.fulfill({ json: { data: { taskIds: ['agent-task'], agents: [{ id: 'agent-1', name: '正在工作', state: 'idle' }], terminals: [{ id: '%1', session: 'shell' }], git: { dirty: false, unpushed: false } } } }));
  await page.route('**/api/workspace-environments/*/destroy', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: '无法确认 Agent 已停止，未销毁 Workspace' } });
  });
  await page.goto('/workspaces');
  await page.getByRole('button', { name: '销毁实例', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '销毁 Workspace', exact: true });
  const button = dialog.getByRole('button', { name: '确认销毁', exact: true });
  await expect(button).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /同时结束以上 Agent/ }).check();
  await expect(button).toBeDisabled();
  await dialog.getByRole('checkbox', { name: '确认同时删除临时存储中的数据' }).check();
  await expect(button).toBeEnabled();
  await button.click();
  await expect(dialog.getByRole('alert')).toHaveText('无法确认 Agent 已停止，未销毁 Workspace');
  expect(requests).toEqual([{ confirm: true, stopAgents: true, deleteData: true }]);
  await page.screenshot({ path: info.outputPath('workspace-destroy.png') });
});

test('native conversation keeps replies visible while grouping diagnostics and displaying the last failed run', async ({ page, context }, info) => {
  await account(context); await environmentRoutes(page, [environment()]);
  const agent = nativeAgent(), events = [agentEvent(1, 'assistant', '已经检查仓库并给出方案。'), ...Array.from({ length: 8 }, (_, i) => agentEvent(i + 2, 'terminal', 'failed to refresh available models: request timed out'))];
  await agentRoutes(page, [agent], events, async (route, path) => {
    if (!path.endsWith('/conversation')) return false;
    await route.fulfill({ json: { data: { items: events.reduce(applyConversationEvent, []), sequence: 9, hasMore: false, messages: [], runs: [{ id: 'run-1', state: 'failed', createdAt: 1, error: "You've hit your usage limit. Try again later." }] } } }); return true;
  });
  await page.goto('/settings');
  await page.locator('input[type=file]').setInputFiles({ name: 'tasks.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ tasks })) });
  await expect(page.getByText(/已合并备份/)).toBeVisible();
  await page.goto('/work/agents/agent-1');
  await expect(page.getByText('已经检查仓库并给出方案。', { exact: true })).toBeVisible();
  await expect(page.getByText('诊断记录 · 8 条', { exact: true })).toBeVisible();
  await expect(page.getByText('模型列表连接超时', { exact: true }).first()).toBeHidden();
  await expect(page.getByText('模型账号额度已用尽', { exact: true })).toBeVisible();
  await page.getByText('诊断记录 · 8 条', { exact: true }).click();
  await expect(page.getByText('模型列表连接超时 · 8 次', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('agent-run-failure.png') });
});
