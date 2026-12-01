import { test, expect } from '@playwright/test';
import { DB } from '../../apps/server/src/db';
import { selectValue } from '../controls';

test.use({ serviceWorkers: 'block' });
const stamp = Date.parse('2026-12-01T12:00:00+08:00');
const title = '通知测试 · 长标题 ' + 'Task reminder 中文 English '.repeat(12);
const task = { id: 'notification-task', title, status: 'todo', kind: 'todo', parentId: null, ownerId: 'fixture', order: 0, tags: [], important: false, urgent: false, createdAt: 1, updatedAt: 1, dueAt: stamp + 3600000, reminders: [{ id: 'first', kind: 'absolute', at: stamp - 1000 }] };

test('local reminders expose Task editing, persist read state, snooze, and fit desktop/mobile themes', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(stamp));
  await page.goto('/settings');
  await page.locator('input[type=file]').setInputFiles({ name: 'notifications.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ tasks: [task] })) });
  await expect(page.getByText(/已合并备份/)).toBeVisible();
  await page.goto('/notifications');
  await expect(page.locator('article')).toHaveCount(1);
  await page.getByRole('button', { name: '标为已读', exact: true }).click();
  await page.reload();
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '标为已读', exact: true })).toHaveCount(0);
  await page.locator('article > button').click();
  const detail = page.getByRole('region', { name: '任务详情', exact: true });
  await expect(detail.getByRole('textbox', { name: '任务标题', exact: true })).toHaveValue(title);
  await detail.getByRole('button', { name: '添加提醒', exact: true }).click();
  await selectValue(detail.getByRole('combobox', { name: '提醒基准' }), 'due');
  await detail.getByRole('spinbutton', { name: '提前分钟数' }).fill('15');
  await detail.getByRole('button', { name: '保存提醒', exact: true }).click();
  await expect(detail.getByText('截止前 15 分钟', { exact: true })).toBeVisible();
  await detail.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  await page.getByRole('button', { name: '10 分钟后提醒', exact: true }).click();
  await page.clock.setFixedTime(new Date(stamp + 600001));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('article')).toHaveCount(2);
  await page.getByRole('button', { name: '全部已读', exact: true }).click();
  await expect(page.getByRole('button', { name: '标为已读', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('notifications-desktop.png'), fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await expect(page.locator('article')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('notifications-mobile-dark.png'), fullPage: true, animations: 'disabled' });
});

test('notification preferences validate quiet hours and survive reload without requesting permission', async ({ page }) => {
  await page.goto('/settings');
  await page.getByLabel('Agent 阶段成果', { exact: true }).uncheck();
  await page.getByRole('button', { name: '设置时段', exact: true }).click();
  await page.getByLabel('免打扰开始', { exact: true }).fill('23:00');
  await page.getByLabel('免打扰结束', { exact: true }).fill('07:30');
  await page.getByRole('button', { name: '保存时段', exact: true }).click();
  await page.reload();
  await expect(page.getByLabel('Agent 阶段成果', { exact: true })).not.toBeChecked();
  await expect(page.getByText('23:00–07:30', { exact: true })).toBeVisible();
});

test('server Agent notifications are durable, readable and isolated across accounts', async ({ page, context }) => {
  const invite = await context.request.post('/api/invites', { headers: { Cookie: process.env.E2E_ADMIN_COOKIE! }, data: {} });
  const { code } = await invite.json();
  const response = await context.request.post('/api/auth/register', { data: { username: `notice_${Date.now()}`, password: 'fixture-password', inviteCode: code } });
  expect(response.ok()).toBe(true); const user = await response.json();
  const db = new DB(process.env.AXIS_E2E_DATA_DIR!);
  try {
    db.saveAgentRecord(user.id, { id: 'notification-agent', taskId: 'task', state: 'idle', updatedAt: Date.now() });
    db.saveAgentReport(user.id, { id: 'notification-report', agentId: 'notification-agent', taskId: 'task', createdAt: Date.now() });
    db.saveAgentReport('another-owner', { id: 'foreign-report', agentId: 'foreign-agent', taskId: 'foreign-task', createdAt: Date.now() });
  } finally { db.close(); }
  await page.goto('/notifications');
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByText('Agent · 阶段成果', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '全部已读', exact: true }).click();
  await page.reload();
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '标为已读', exact: true })).toHaveCount(0);
  await context.request.post('/api/auth/logout');
  await page.reload();
  await expect(page.locator('article')).toHaveCount(0);
});
