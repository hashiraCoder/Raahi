import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Site } from '@raahi/contracts';
import { loadConfig } from '../config.js';
import { DynamoRepository } from '../storage/dynamodb.js';
import type { RaahiRepository } from '../storage/repository.js';

export function loadShiftedDemoSites(nowMs = Date.now()): Site[] {
  const candidates = [
    resolve(process.cwd(), 'Raahi_Antigravity_SDLC/Raahi/contracts/demo.json'),
    resolve(process.cwd(), '../../Raahi_Antigravity_SDLC/Raahi/contracts/demo.json'),
  ];
  const path = candidates.find((p) => {
    try {
      readFileSync(p);
      return true;
    } catch {
      return false;
    }
  });
  if (!path) {
    throw new Error('Could not locate contracts/demo.json');
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as {
    synthetic: boolean;
    clock: string;
    sites: Site[];
  };
  const baseMs = Date.parse(raw.clock);
  const shiftMs = nowMs - baseMs;
  return raw.sites.map((s) => ({
    ...s,
    reportedAt: s.reportedAt ? new Date(Date.parse(s.reportedAt) + shiftMs).toISOString() : null,
  }));
}

export async function runSeed(repo: RaahiRepository, reset: boolean): Promise<void> {
  const sites = loadShiftedDemoSites();
  const result = await repo.seedDemoData(sites, reset);
  if (!result.seeded) {
    console.log(
      `Demo sites already present (${result.count}). Pass --reset to wipe and re-seed.`
    );
  } else {
    console.log(`Seeded ${result.count} synthetic demo sites (D has 3 available spaces).`);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('seed.js')) {
  const config = loadConfig();
  const reset = process.argv.includes('--reset');
  const repo = new DynamoRepository(config);
  runSeed(repo, reset)
    .then(() => repo.close?.())
    .catch((err) => {
      console.error('Seed failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
