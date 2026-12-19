import { randomUUID } from 'node:crypto';
import type { RaahiRepository } from '../storage/repository.js';

export async function runExpirySweep(
  repo: RaahiRepository,
  nowIso = new Date().toISOString()
): Promise<number> {
  const due = await repo.listDueHolds(nowIso);
  let expiredCount = 0;
  for (const c of due) {
    const ok = await repo.expireHoldSystem(c.id, nowIso, `exp-${randomUUID()}`);
    if (ok) expiredCount += 1;
  }
  return expiredCount;
}

export function startExpiryWorker(repo: RaahiRepository, intervalMs = 60_000): () => void {
  const timer = setInterval(() => {
    runExpirySweep(repo).catch((err) => {
      console.error('Expiry sweep error:', err instanceof Error ? err.message : err);
    });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
