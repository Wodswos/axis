import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { account, environment, environmentRoutes } from '../workspace-fixture';
import { agentRoutes, nativeAgent } from '../agent-fixture';
import { createHash } from 'node:crypto';
test.use({ serviceWorkers: 'block' });

async function openTerminal(page: Page, context: BrowserContext) {
  await account(context);
  await environmentRoutes(page, [environment()]);
  const pane = { id: '%1', session: 'nxt-agent-1', sessionId: '$1', window: 'shell', title: 'shell', command: 'bash', directory: '/work', pid: 123, serverPid: 100, dead: false };
  await agentRoutes(page, [{ ...nativeAgent(), terminalPane: pane }]);
  const frames: Buffer[] = [];
  const connections: string[] = [];
  await page.routeWebSocket('**/api/workspace-terminal/attach?*', ws => {
    connections.push(ws.url());
    ws.onMessage(message => {
      if (typeof message === 'string' && message === '{"type":"start"}') {
        ws.send(JSON.stringify({ type: 'ready' }));
        ws.send(Buffer.from('\x1b[2J\x1b[Hclipboard fixture ready\r\n\x1b[?2004h'));
      } else frames.push(Buffer.isBuffer(message) ? message : Buffer.from(message));
    });
  });
  await page.goto('/work/agents/agent-1');
  await page.getByRole('button', { name: '打开终端', exact: true }).click();
  await expect(page.getByText('已连接', { exact: true })).toBeVisible();
  await expect(page.locator('.xterm-screen')).toBeVisible();
  return { frames, connections, input: page.locator('.xterm-helper-textarea') };
}

test('terminal follows the interface live; manual theme persists without reconnecting or sending input', async ({ page, context }, info) => {
  const { frames, connections } = await openTerminal(page, context);
  const terminal = page.locator('[data-terminal-theme]');
  const control = page.getByRole('combobox', { name: '终端主题', exact: true });
  const choose = async (label: string) => {
    await control.click();
    await page.getByRole('option', { name: label, exact: true }).click();
  };
  await expect(control).toHaveAttribute('data-value', 'auto');
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await expect(terminal).toHaveAttribute('data-terminal-theme', 'light');
  const light = await terminal.evaluate(element => getComputedStyle(element).backgroundColor);
  await expect(page.locator('.xterm-viewport')).toHaveCSS('background-color', light);
  await page.screenshot({ path: info.outputPath('terminal-light.png') });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await expect(terminal).toHaveAttribute('data-terminal-theme', 'dark');
  const dark = await terminal.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(dark).not.toBe(light);
  await expect(page.locator('.xterm-viewport')).toHaveCSS('background-color', dark);
  await page.screenshot({ path: info.outputPath('terminal-dark.png') });
  await choose('浅色');
  await expect(terminal).toHaveAttribute('data-terminal-theme', 'light');
  await expect(page.locator('.xterm-viewport')).toHaveCSS('background-color', light);
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await choose('深色');
  await expect(terminal).toHaveAttribute('data-terminal-theme', 'dark');
  await expect(page.locator('.xterm-viewport')).toHaveCSS('background-color', dark);
  expect(connections).toHaveLength(1);
  expect(frames).toHaveLength(0);
  await page.reload();
  await page.getByRole('button', { name: '打开终端', exact: true }).click();
  await expect(control).toHaveAttribute('data-value', 'dark');
  await expect(terminal).toHaveAttribute('data-terminal-theme', 'dark');
  await choose('跟随界面');
  await expect(terminal).toHaveAttribute('data-terminal-theme', await page.evaluate(() => document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  expect(frames).toHaveLength(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await control.click();
  await expect(page.getByRole('option', { name: '浅色', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('terminal-theme-mobile.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
});

test('terminal preference is isolated between accounts in the same browser', async ({ page, context }) => {
  await openTerminal(page, context);
  const control = page.getByRole('combobox', { name: '终端主题', exact: true });
  await control.click(); await page.getByRole('option', { name: '深色', exact: true }).click();
  await expect(control).toHaveAttribute('data-value', 'dark');
  await account(context);
  await page.reload();
  await page.getByRole('button', { name: '打开终端', exact: true }).click();
  await expect(control).toHaveAttribute('data-value', 'auto');
});

test('HTTP fallback pastes only after confirmation and preserves Unicode and bracketed paste across frame limits', async ({ page, context }, info) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  const { frames } = await openTerminal(page, context);
  await page.getByRole('button', { name: '粘贴', exact: true }).click();
  await page.screenshot({ path: info.outputPath('terminal-paste.png') });
  const field = page.getByRole('textbox', { name: '粘贴到终端的内容' });
  await field.fill('不会发送'); await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(frames).toHaveLength(0);
  await page.getByRole('button', { name: '粘贴', exact: true }).click();
  const text = '中文😀'.repeat(8000) + '\n第二行';
  await field.fill(text); expect(frames).toHaveLength(0);
  await page.getByRole('button', { name: '粘贴到终端', exact: true }).click();
  const expected = '\x1b[200~' + text.replace(/\n/g, '\r') + '\x1b[201~';
  const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
  await expect.poll(() => digest(Buffer.concat(frames))).toBe(digest(expected));
  expect(frames.every(frame => frame.byteLength <= 32768)).toBe(true);
  await expect(field).toHaveCount(0);
});

test('terminal selection copies on HTTP while Ctrl+C without selection still interrupts', async ({ page, context }, info) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const original = document.execCommand.bind(document);
    document.execCommand = (command, ...args) => {
      if (command !== 'copy') return original(command, ...args);
      (window as any).__terminalCopy = (document.activeElement as HTMLTextAreaElement)?.value;
      return true;
    };
  });
  const { frames, input } = await openTerminal(page, context);
  await input.focus(); await page.keyboard.press('Control+c');
  await expect.poll(() => Buffer.concat(frames).toString()).toBe('\x03'); frames.splice(0);
  const screen = page.locator('.xterm-screen');
  const rect = (await screen.boundingBox())!;
  await page.mouse.move(rect.x + 1, rect.y + 7); await page.mouse.down();
  await page.mouse.move(rect.x + 160, rect.y + 7, { steps: 8 }); await page.mouse.up();
  await page.screenshot({ path: info.outputPath('terminal-selection.png') });
  await page.keyboard.press('Meta+c');
  await expect.poll(() => page.evaluate(() => (window as any).__terminalCopy)).toContain('clipboard');
  expect(frames).toHaveLength(0);
  await page.getByRole('button', { name: '复制选区', exact: true }).click();
  await expect(page.getByText('已复制选区', { exact: true })).toBeVisible();
});

test('native paste and clipboard-button paste each send exactly once', async ({ page, context }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => 'button paste' } }));
  const { frames, input } = await openTerminal(page, context);
  await input.focus();
  await input.evaluate(element => { const data = new DataTransfer(); data.setData('text/plain', 'native 粘贴'); element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })); });
  await expect.poll(() => Buffer.concat(frames).toString()).toBe('\x1b[200~native 粘贴\x1b[201~');
  frames.splice(0);
  await page.getByRole('button', { name: '粘贴', exact: true }).click();
  await expect.poll(() => Buffer.concat(frames).toString()).toBe('\x1b[200~button paste\x1b[201~');
  await expect(page.getByRole('textbox', { name: '粘贴到终端的内容' })).toHaveCount(0);
});

test('browser clipboard shortcuts work with a real clipboard and the HTTP copy fallback', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Playwright only exposes native clipboard permission automation in Chromium; synthetic and HTTP fallback paste/copy run in both engines.');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { frames, input } = await openTerminal(page, context);
  await page.evaluate(() => navigator.clipboard.writeText('real clipboard 中文'));
  await input.focus(); await page.keyboard.press('Control+v');
  await expect.poll(() => Buffer.concat(frames).toString()).toBe('\x1b[200~real clipboard 中文\x1b[201~');
  frames.splice(0);
  await page.evaluate(() => {
    (window as any).__readClipboard = navigator.clipboard.readText.bind(navigator.clipboard);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  });
  const rect = (await page.locator('.xterm-screen').boundingBox())!;
  await page.mouse.move(rect.x + 1, rect.y + 7); await page.mouse.down();
  await page.mouse.move(rect.x + 160, rect.y + 7, { steps: 8 }); await page.mouse.up();
  await page.keyboard.press('Control+Shift+c');
  await expect.poll(() => page.evaluate(() => (window as any).__readClipboard())).toContain('clipboard fixture');
  expect(frames).toHaveLength(0);
});
