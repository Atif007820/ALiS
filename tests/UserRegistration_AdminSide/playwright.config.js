import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defineConfig } from '@playwright/test';

const frameworkRoot = dirname(fileURLToPath(import.meta.url));
const settings = JSON.parse(readFileSync(resolve(frameworkRoot, 'config/runSettings.json'), 'utf8'));
const parallel = process.env.REGISTER_PARALLEL === 'true';
const configuredWorkers = process.env.REGISTER_WORKERS
  ?? (parallel ? settings.parallelWorkers : (process.env.CI ? settings.ciWorkers : settings.workers));
const workers = Number(configuredWorkers);
const excelReportUrl = pathToFileURL(resolve(frameworkRoot, 'playwright-report', 'latest-registration-report.xlsx')).href;

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.js',
  timeout: settings.testTimeoutMs,
  expect: { timeout: settings.expectTimeoutMs },
  fullyParallel: parallel || settings.fullyParallel,
  workers: Number.isSafeInteger(workers) && workers > 0 ? workers : settings.workers,
  forbidOnly: Boolean(process.env.CI),
  retries: settings.retries,
  metadata: { 'Excel Report': excelReportUrl },
  reporter: [
    ['list'],
    ['./reporters/RegistrationExcelReporter.js'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  use: {
    browserName: 'chromium',
    headless: process.env.REGISTER_HEADED === 'true' ? false : settings.headless,
    viewport: settings.viewport,
    actionTimeout: settings.actionTimeoutMs,
    navigationTimeout: settings.navigationTimeoutMs,
    launchOptions: {
      slowMo: Number(process.env.REGISTER_SLOW_MO ?? settings.slowMo ?? 0),
      args: settings.maximizeWindow ? ['--start-maximized'] : [],
    },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: settings.video ?? 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
