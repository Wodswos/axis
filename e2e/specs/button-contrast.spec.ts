import { test, expect, type Locator, type Page } from '@playwright/test';
import { account, config, tasks, environment, environmentRoutes } from '../workspace-fixture';
import { agentRoutes } from '../agent-fixture';

async function contrast(button: Locator) {
  return button.evaluate(element => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const rgba = (color: string) => {
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const layers: number[][] = [];
    for (let node: Element | null = element; node; node = node.parentElement) layers.unshift(rgba(getComputedStyle(node).backgroundColor));
    const composite = (fg: number[], bg: number[]) => fg.slice(0, 3).map((value, i) => value * fg[3]! / 255 + bg[i]! * (1 - fg[3]! / 255));
    const background = layers.reduce((bg, fg) => composite(fg, bg), [255, 255, 255]);
    const foreground = composite(rgba(getComputedStyle(element).color), background);
    const luminance = (rgb: number[]) => rgb.map(value => { const s = value / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i]!, 0);
    const a = luminance(foreground), b = luminance(background);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  });
}

async function checkStates(page: Page, button: Locator) {
  await expect(button).toBeEnabled();
  await page.mouse.move(0, 0);
  await expect.poll(() => contrast(button), { message: 'Default button contrast' }).toBeGreaterThanOrEqual(4.5);
  await expect(button).toHaveCSS('font-size', '13px');
  await button.hover();
  await expect.poll(() => contrast(button), { message: 'Hovered button contrast' }).toBeGreaterThanOrEqual(4.5);
  await page.mouse.down();
  try {
    // Check after the declared color transition, not its first frame.
    await page.waitForTimeout(200);
    expect(await contrast(button), 'Pressed button contrast').toBeGreaterThanOrEqual(4.5);
  } finally { await page.mouse.move(0, 0); await page.mouse.up(); }
  // Enter keyboard modality, then focus the target independently of the engine's
  // platform-specific tab order (Safari may skip buttons by default).
  await page.keyboard.press('Tab'); await button.focus();
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-width', '2px');
  await expect.poll(() => contrast(button), { message: 'Focused button contrast' }).toBeGreaterThanOrEqual(4.5);
}

for (const mode of ['light', 'dark'] as const) for (const accent of ['mono', 'emerald']) {
  test(`${mode} ${accent}: habit and Agent primary buttons retain readable labels in every interaction state`, async ({ page, context }, info) => {
    await account(context);
    await page.addInitScript(({ mode, accent }) => localStorage.setItem('cortex-theme', JSON.stringify({ state: { mode, accent }, version: 1 })), { mode, accent });
    await environmentRoutes(page, [environment()]);
    await agentRoutes(page, []);
    await page.goto('/habits');
    const create = page.getByRole('button', { name: '新习惯', exact: true });
    await checkStates(page, create);
    await create.click();
    const dialog = page.getByRole('dialog', { name: '新习惯', exact: true });
    const submit = dialog.getByRole('button', { name: '创建', exact: true });
    await expect(submit).toBeDisabled();
    await dialog.getByLabel('习惯名称').fill('按钮对比度检查');
    await checkStates(page, submit);
    await page.screenshot({ path: info.outputPath('habit-buttons.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.goto('/settings');
    await page.locator('input[type=file]').setInputFiles({ name: 'buttons.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      tasks, workspaces: [{ id: 'agent-project', mode: 'override', ...config }],
      settings: { servers: [{ id: 'agent-host', name: 'Agent 主机', host: 'fixture@host.invalid' }] },
    })) });
    await expect(page.getByText(/已合并备份/)).toBeVisible();
    await page.goto('/tasks?project=agent-project&view=mindmap&scope=all');
    await page.locator('.react-flow__node[data-id="agent-task"] [data-mind-title]').click();
    const agentButton = page.getByRole('region', { name: 'Workspace Agents', exact: true }).getByRole('button', { name: '创建 Agent', exact: true });
    await checkStates(page, agentButton);
    await page.screenshot({ path: info.outputPath('agent-button.png'), animations: 'disabled' });
  });
}
