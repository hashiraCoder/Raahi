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
    zone: s.zone ?? 'KASHMERE_GATE',
    reportedAt: s.reportedAt ? new Date(Date.parse(s.reportedAt) + shiftMs).toISOString() : null,
  }));
}

export function loadMultiZoneSyntheticSites(nowMs = Date.now()): Site[] {
  const baseSites = loadShiftedDemoSites(nowMs);
  const minsAgo = (m: number) => new Date(nowMs - m * 60_000).toISOString();
  const extraSites: Site[] = [
    {
      id: 'AV_1',
      label: 'Anand Vihar Shelter 1 [Synthetic]',
      zone: 'ANAND_VIHAR',
      family: true,
      stepFree: true,
      accepting: true,
      capacity: 16,
      occupied: 10,
      reserved: 0,
      reportedAt: minsAgo(8),
      distanceM: 450,
      version: 1,
    },
    {
      id: 'AV_2',
      label: 'Anand Vihar Shelter 2 [Synthetic]',
      zone: 'ANAND_VIHAR',
      family: false,
      stepFree: false,
      accepting: true,
      capacity: 20,
      occupied: 12,
      reserved: 0,
      reportedAt: minsAgo(12),
      distanceM: 800,
      version: 1,
    },
    {
      id: 'NDLS_1',
      label: 'Paharganj Hub [Synthetic]',
      zone: 'NEW_DELHI_STATION',
      family: true,
      stepFree: false,
      accepting: true,
      capacity: 18,
      occupied: 14,
      reserved: 0,
      reportedAt: minsAgo(5),
      distanceM: 350,
      version: 1,
    },
    {
      id: 'NDLS_2',
      label: 'Ajmeri Gate Care [Synthetic]',
      zone: 'NEW_DELHI_STATION',
      family: true,
      stepFree: true,
      accepting: true,
      capacity: 12,
      occupied: 11,
      reserved: 0,
      reportedAt: minsAgo(15),
      distanceM: 620,
      version: 1,
    },
    {
      id: 'SKK_1',
      label: 'Sarai Kale Khan Transit [Synthetic]',
      zone: 'SARAI_KALE_KHAN',
      family: true,
      stepFree: true,
      accepting: true,
      capacity: 14,
      occupied: 6,
      reserved: 0,
      reportedAt: minsAgo(10),
      distanceM: 500,
      version: 1,
    },
    {
      id: 'DWK_1',
      label: 'Dwarka Sector 10 [Synthetic]',
      zone: 'DWARKA',
      family: true,
      stepFree: true,
      accepting: false,
      capacity: 15,
      occupied: 9,
      reserved: 0,
      reportedAt: minsAgo(10),
      distanceM: 700,
      version: 1,
    },
    {
      id: 'DWK_2',
      label: 'Dwarka Sector 3 [Synthetic]',
      zone: 'DWARKA',
      family: false,
      stepFree: false,
      accepting: true,
      capacity: 10,
      occupied: 10,
      reserved: 0,
      reportedAt: minsAgo(20),
      distanceM: 1100,
      version: 1,
    },
    {
      id: 'ROH_1',
      label: 'Rohini Sector 7 [Synthetic]',
      zone: 'ROHINI',
      family: false,
      stepFree: true,
      accepting: true,
      capacity: 22,
      occupied: 14,
      reserved: 0,
      reportedAt: minsAgo(7),
      distanceM: 600,
      version: 1,
    },
    {
      id: 'ROH_2',
      label: 'Rohini Sector 11 [Synthetic]',
      zone: 'ROHINI',
      family: true,
      stepFree: false,
      accepting: true,
      capacity: 12,
      occupied: 5,
      reserved: 0,
      reportedAt: minsAgo(45),
      distanceM: 950,
      version: 1,
    },
    {
      id: 'CP_1',
      label: 'Shivaji Stadium Annex [Synthetic]',
      zone: 'CONNAUGHT_PLACE',
      family: true,
      stepFree: true,
      accepting: true,
      capacity: 12,
      occupied: 8,
      reserved: 0,
      reportedAt: minsAgo(6),
      distanceM: 550,
      version: 1,
    },
  ];
  return [...baseSites, ...extraSites];
}

export async function runSeed(repo: RaahiRepository, reset: boolean): Promise<void> {
  const sites = loadMultiZoneSyntheticSites();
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
