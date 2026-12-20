import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { loadMultiZoneSyntheticSites } from './scripts/seed.js';
import { startExpiryWorker } from './worker/expirer.js';

async function main() {
  const config = loadConfig();
  const { app, repo, ai } = await createApp(config);

  if (repo.name === 'memory') {
    await repo.seedDemoData(loadMultiZoneSyntheticSites(), true);
  }

  const stopWorker = startExpiryWorker(repo, 60_000);

  const server = app.listen(config.port, () => {
    console.log(
      `Raahi API (${config.appMode}) listening on http://127.0.0.1:${config.port} | storage=${repo.name} | ai=${ai.mode}`
    );
  });

  const shutdown = () => {
    stopWorker();
    server.close(() => {
      repo.close?.().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Startup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
