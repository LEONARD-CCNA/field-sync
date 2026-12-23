import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  use: { baseURL: 'http://localhost:3107', channel: 'chrome', viewport: { width: 390, height: 844 } },
  webServer: { command: 'rm -rf /tmp/field-sync-e2e && node dist/server/main.js demo', env: { PORT: '3107', DB_PATH: '/tmp/field-sync-e2e/db.sqlite3' }, url: 'http://localhost:3107' },
})
