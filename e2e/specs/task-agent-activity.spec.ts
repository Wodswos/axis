import { test, expect, type Page } from '@playwright/test';
import { account } from '../workspace-fixture';
import { nativeAgent, agentRoutes } from '../agent-fixture';

test.use({ serviceWorkers: 'block', hasTouch: true, viewport: { width: 1440, height: 960 } });
const day = new Date();
day.setHours(12, 0, 0, 0);
const task = (id: string, patch: Record<string, unknown> = {}) => ({
  id, title: id, parentId: 'signals', kind: 'todo', status: 'todo', order: 0, ownerId: 'fixture', tags: [],
  important: true, urgent: false, startAt: day.getTime() - 3600000, dueAt: day.getTime(), createdAt: 1, updatedAt: 1, ...patch,
});
const fixtures = [task('signals', { title: 'Agent 状态提示', kind: 'node', project: true, parentId: null }),
  task('running', { title: '实现任务 Agent working' }), task('review', { title: '核对本轮成果', order: 1 }),
  task('waiting', { title: '等待工具授权', order: 2 }), task('error', { title: '检查 Agent 连接', order: 3 }), task('plain', { title: '普通任务', order: 4 }),
  task('long', { title: '超长中文 English title '.repeat(12), order: 4 })];
const rows = () => [
  { ...nativeAgent('run', '实现 Agent'), taskId: 'running', state: 'running' },
  { ...nativeAgent('review', '审阅 Agent'), taskId: 'review', currentRound: { state: 'awaiting_review' } },
  { ...nativeAgent('parallel', '并行 Agent'), taskId: 'review', state: 'running' },
  { ...nativeAgent('wait', '授权 Agent'), taskId: 'waiting', state: 'waiting', waitReason: 'permission' },
  { ...nativeAgent('long'), taskId: 'long', state: 'running' },
  { ...nativeAgent('error'), taskId: 'error', state: 'disconnected' },
];
async function seed(page: Page) {
  await page.goto('/settings');
  await page.locator('input[type=file]').setInputFiles({ name: 'signals.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ tasks: fixtures, settings: { mindClickOpensDetails: false } })) });
  await expect(page.getByText(/已合并备份/)).toBeVisible();
}
const badge = (page: Page, id: string) => page.locator(`[data-agent-task="${id}"]`).first();
async function checkContrast(page: Page) {
  const ratios = await page.locator('[data-agent-activity]').evaluateAll(elements => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const luminance = (color: string) => {
      ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => {
        v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    };
    return elements.map(el => {
      const style = getComputedStyle(el), a = luminance(style.color), b = luminance(style.backgroundColor);
      return { kind: el.getAttribute('data-agent-activity'), ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
    });
  });
  for (const { kind, ratio } of ratios) expect(ratio, `${kind} contrast`).toBeGreaterThanOrEqual(4.5);
}

test('shared live signals cover all five views and link to the correct Agent without editing the task', async ({ page, context }, info) => {
  await account(context);
  const agents = rows();
  await agentRoutes(page, agents);
  let requests = 0;
  await page.route('**/api/agents', route => { requests++; return route.fulfill({ json: { data: agents } }); });
  await seed(page);
  await page.goto('/tasks?project=signals&view=list&scope=all');
  await expect(badge(page, 'running')).toHaveAttribute('data-agent-activity', 'running');
  await expect(badge(page, 'review')).toContainText('待验收');
  await expect(badge(page, 'review')).toContainText('2');
  await checkContrast(page);
  await expect(page.locator('[data-agent-task="plain"], [data-agent-task="signals"]')).toHaveCount(0);
  expect(requests).toBeLessThanOrEqual(2);
  await badge(page, 'review').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu', { name: '任务的 Agent' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /审阅 Agent/ })).toHaveAttribute('href', '/work/agents/review');
  await expect(page.getByRole('menuitem', { name: /并行 Agent/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(badge(page, 'review')).toBeFocused();
  await page.screenshot({ path: info.outputPath('desktop-list.png') });
  for (const [view, label] of [['gantt', '甘特图'], ['mindmap', '导图'], ['matrix', '四象限'], ['timeline', '日历']]) {
    await page.goto(`/tasks?project=signals&view=${view}&scope=month`);
    await expect(badge(page, 'review'), label).toHaveAttribute('data-agent-activity', 'review');
    await expect(badge(page, 'running'), label).toHaveAttribute('data-agent-activity', 'running');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (view === 'mindmap') {
      await badge(page, 'review').click();
      await expect(page.getByRole('menu', { name: '任务的 Agent' })).toBeVisible();
      await page.keyboard.press('Escape');
      const nodes = await page.locator('.react-flow__node').evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom };
      }));
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]!, b = nodes[j]!;
        expect(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y).toBe(true);
      }
      await page.getByRole('button', { name: '全局视图', exact: true }).click();
    }
    await page.screenshot({ path: info.outputPath(`desktop-${view}.png`) });
  }
  await page.goto('/tasks?project=signals&view=list&scope=all');
  agents[1]!.currentRound = { state: 'accepted' } as any;
  agents[2]!.state = 'idle';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('[data-agent-task="review"]')).toHaveCount(0);
  await expect(badge(page, 'running')).toBeVisible();
  await badge(page, 'running').click();
  await page.getByRole('menuitem', { name: /实现 Agent/ }).click();
  await expect(page).toHaveURL(/\/work\/agents\/run$/);
});

test('narrow layouts, dark contrast, large counts and unavailable states remain readable', async ({ page, context }, info) => {
  await account(context);
  const agents = rows();
  agents.push(...Array.from({ length: 100 }, (_, i) => ({ ...nativeAgent(`extra-${i}`), taskId: 'review', state: 'running' })));
  await agentRoutes(page, agents);
  await seed(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  for (const view of ['list', 'gantt', 'mindmap', 'matrix', 'timeline']) {
    await page.goto(`/tasks?project=signals&view=${view}&scope=month`);
    await expect(badge(page, 'review')).toBeVisible();
    if (view === 'mindmap') await page.getByRole('button', { name: '全局视图', exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`mobile-dark-${view}.png`) });
  }
  await page.goto('/tasks?project=signals&view=list&scope=all');
  await expect(badge(page, 'review')).toContainText('99+');
  await checkContrast(page);
  await badge(page, 'review').tap();
  const menu = page.getByRole('menu', { name: '任务的 Agent' });
  await expect(menu).toBeVisible();
  const rect = (await menu.boundingBox())!;
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
  await page.route('**/api/agents', route => route.fulfill({ status: 503, json: {} }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('[data-agent-activity]')).toHaveCount(0);
  await expect(page.getByText('普通任务', { exact: true }).first()).toBeVisible();
});
