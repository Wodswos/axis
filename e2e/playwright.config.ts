import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Node fixtures and the browser must agree on "today", including month boundaries
// when a UTC CI runner is still on the previous day in Shanghai.
const timezoneId = 'Asia/Shanghai';
process.env.TZ = timezoneId;

// Inherited by the server, global setup and workers, including replacement workers.
// Only test fixtures can access this directory; no seeding endpoint is exposed.
process.env.NEXUS_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'nexus-e2e-'));

/**
 * E2E:跑在「真栈」上 —— 先起 server(含静态 web 构建产物),Playwright 直接打它。
 * 前置:pnpm build(web + server 已构建)。
 * 跑法:pnpm --filter @nexus/e2e e2e
 */
export default defineConfig({
  testDir: './specs',
  globalSetup: './setup.ts',
  workers: 1,
  timeout: 30_000,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? '39901'}`,
    timezoneId,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node server.mjs',
    url: `http://127.0.0.1:${process.env.E2E_PORT ?? '39901'}/healthz`,
    reuseExistingServer: false,
    timeout: 15_000,
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } } },
    // webkit 与 iOS Safari 同引擎,是手机端行为的最接近近似(Linux 上可跑)
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
