import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:3001',
    headless: true,
  },
  webServer: {
    command: 'node apps/api/dist/server.js',
    url: 'http://127.0.0.1:3001/healthz',
    reuseExistingServer: !process.env.CI,
    env: {
      APP_MODE: 'demo',
      DEMO_ONLY: 'true',
      PORT: '3001',
      STORAGE_ADAPTER: 'memory',
      AI_MODE: 'off',
    },
  },
});
