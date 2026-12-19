import type { Receipt, Site } from '@raahi/contracts';
import { DomainError, refreshSiteCounts, expireHold } from '@raahi/domain';
import type {
  CaseListFilter,
  CreateCaseParams,
  MutateCaseParams,
  MutationResult,
  Paginated,
  RaahiRepository,
  RefreshSiteParams,
  SessionRecord,
  StoredCase,
  StoredEvent,
} from './repository.js';

interface IdempEntry {
  requestDigest: string;
  receipt: Receipt;
  expiresAtMs: number;
}

const PAGE_LIMIT = 50;

export class MemoryRepository implements RaahiRepository {
  public readonly name = 'memory';
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly sites = new Map<string, Site>();
  private readonly cases = new Map<string, StoredCase>();
  private readonly events = new Map<string, StoredEvent[]>();
  private readonly idempotency = new Map<string, IdempEntry>();
  private lock: Promise<void> = Promise.resolve();

  private async withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const prev = this.lock;
    this.lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private idempKey(userId: string, key: string): string {
    return `${userId}::${key}`;
  }

  private checkIdemp(userId: string, key: string, digest: string, nowIso: string): Receipt | null {
    const entry = this.idempotency.get(this.idempKey(userId, key));
    if (!entry) return null;
    if (Date.parse(nowIso) > entry.expiresAtMs) {
      this.idempotency.delete(this.idempKey(userId, key));
      return null;
    }
    if (entry.requestDigest !== digest) {
      throw new DomainError('KEY_REUSED', 'Idempotency key reused with different payload', 409);
    }
    return entry.receipt;
  }

  private saveIdemp(userId: string, key: string, digest: string, receipt: Receipt, nowIso: string): void {
    this.idempotency.set(this.idempKey(userId, key), {
      requestDigest: digest,
      receipt,
      expiresAtMs: Date.parse(nowIso) + 24 * 60 * 60_000,
    });
  }

  async createSession(session: SessionRecord): Promise<void> {
    this.sessions.set(session.tokenDigest, { ...session });
  }

  async getSession(tokenDigest: string): Promise<SessionRecord | null> {
    return this.sessions.get(tokenDigest) ?? null;
  }

  async deleteSession(tokenDigest: string): Promise<void> {
    this.sessions.delete(tokenDigest);
  }

  async listSites(cursor?: string): Promise<Paginated<Site>> {
    const all = Array.from(this.sites.values())
      .map((s) => ({ ...s }))
      .sort((a, b) => a.distanceM - b.distanceM || a.id.localeCompare(b.id));
    const offset = cursor ? Number(cursor) || 0 : 0;
    const items = all.slice(offset, offset + PAGE_LIMIT);
    const nextCursor = offset + PAGE_LIMIT < all.length ? String(offset + PAGE_LIMIT) : null;
    return { items, nextCursor };
  }

  async getSite(siteId: string): Promise<Site | null> {
    const s = this.sites.get(siteId);
    return s ? { ...s } : null;
  }

  async listCasesScoped(filter: CaseListFilter, cursor?: string): Promise<Paginated<StoredCase>> {
    let all = Array.from(this.cases.values()).map((c) => ({ ...c }));
    if (filter.ownerId) {
      all = all.filter((c) => c.ownerId === filter.ownerId);
    }
    if (filter.shelterId) {
      all = all.filter((c) => c.shelterId === filter.shelterId);
    }
    if (filter.status) {
      all = all.filter((c) => c.status === filter.status);
    }
    all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    const offset = cursor ? Number(cursor) || 0 : 0;
    const items = all.slice(offset, offset + PAGE_LIMIT);
    const nextCursor = offset + PAGE_LIMIT < all.length ? String(offset + PAGE_LIMIT) : null;
    return { items, nextCursor };
  }

  async getCase(caseId: string): Promise<StoredCase | null> {
    const c = this.cases.get(caseId);
    return c ? { ...c } : null;
  }

  async listCaseEvents(caseId: string, cursor?: string): Promise<Paginated<StoredEvent>> {
    const all = (this.events.get(caseId) ?? []).map((e) => ({ ...e }));
    const offset = cursor ? Number(cursor) || 0 : 0;
    const items = all.slice(offset, offset + PAGE_LIMIT);
    const nextCursor = offset + PAGE_LIMIT < all.length ? String(offset + PAGE_LIMIT) : null;
    return { items, nextCursor };
  }

  async createCaseWithIdempotency(params: CreateCaseParams): Promise<MutationResult> {
    return this.withLock(() => {
      const existing = this.checkIdemp(
        params.userId,
        params.idempotencyKey,
        params.requestDigest,
        params.nowIso
      );
      if (existing) return { receipt: existing, replayed: true };

      this.cases.set(params.caseRecord.id, { ...params.caseRecord });
      this.events.set(params.caseRecord.id, [
        {
          ...params.event,
          version: params.caseRecord.version,
          actorRef: params.userId,
          correlationId: params.correlationId,
        },
      ]);
      const receipt: Receipt = {
        id: params.caseRecord.id,
        version: params.caseRecord.version,
        at: params.nowIso,
      };
      this.saveIdemp(params.userId, params.idempotencyKey, params.requestDigest, receipt, params.nowIso);
      return { receipt, replayed: false };
    });
  }

  async mutateCaseWithIdempotency(params: MutateCaseParams): Promise<MutationResult> {
    return this.withLock(() => {
      const existing = this.checkIdemp(
        params.userId,
        params.idempotencyKey,
        params.requestDigest,
        params.nowIso
      );
      if (existing) return { receipt: existing, replayed: true };

      const currentCase = this.cases.get(params.caseId);
      if (!currentCase) {
        throw new DomainError('NOT_FOUND', 'Case not found', 404);
      }

      const targetSiteId = params.siteIdOverride ?? currentCase.shelterId;
      let currentSite: Site | undefined;
      if (targetSiteId) {
        currentSite = this.sites.get(targetSiteId);
      }
      if (params.requireSite && !currentSite) {
        throw new DomainError('SITE_NOT_FOUND', 'Linked shelter not found', 404);
      }

      const result = params.compute({ ...currentCase }, currentSite ? { ...currentSite } : undefined);

      const updatedCase: StoredCase = {
        ...result.nextCase,
        ownerId: currentCase.ownerId,
        previousShelterId: result.previousShelterId ?? currentCase.previousShelterId,
      };
      this.cases.set(updatedCase.id, updatedCase);

      if (result.nextSite) {
        this.sites.set(result.nextSite.id, { ...result.nextSite });
      }

      const list = this.events.get(updatedCase.id) ?? [];
      list.push({
        ...result.event,
        version: updatedCase.version,
        actorRef: params.userId,
        correlationId: params.correlationId,
        previousShelterId: result.previousShelterId,
      });
      this.events.set(updatedCase.id, list);

      const receipt: Receipt = {
        id: updatedCase.id,
        version: updatedCase.version,
        at: params.nowIso,
      };
      this.saveIdemp(params.userId, params.idempotencyKey, params.requestDigest, receipt, params.nowIso);
      return { receipt, replayed: false };
    });
  }

  async refreshSiteWithIdempotency(params: RefreshSiteParams): Promise<MutationResult> {
    return this.withLock(() => {
      const existing = this.checkIdemp(
        params.userId,
        params.idempotencyKey,
        params.requestDigest,
        params.nowIso
      );
      if (existing) return { receipt: existing, replayed: true };

      const currentSite = this.sites.get(params.siteId);
      if (!currentSite) {
        throw new DomainError('NOT_FOUND', 'Shelter not found', 404);
      }

      const nextSite = refreshSiteCounts(
        currentSite,
        params.expectedSiteVersion,
        params.occupied,
        params.accepting,
        params.nowIso
      );
      this.sites.set(nextSite.id, nextSite);

      const receipt: Receipt = {
        id: nextSite.id,
        version: nextSite.version,
        at: params.nowIso,
      };
      this.saveIdemp(params.userId, params.idempotencyKey, params.requestDigest, receipt, params.nowIso);
      return { receipt, replayed: false };
    });
  }

  async listDueHolds(nowIso: string): Promise<StoredCase[]> {
    const nowMs = Date.parse(nowIso);
    return Array.from(this.cases.values())
      .filter(
        (c) =>
          c.status === 'HELD' &&
          c.expiresAt !== undefined &&
          Date.parse(c.expiresAt) <= nowMs
      )
      .map((c) => ({ ...c }));
  }

  async expireHoldSystem(caseId: string, nowIso: string, correlationId: string): Promise<boolean> {
    return this.withLock(() => {
      const currentCase = this.cases.get(caseId);
      if (!currentCase || currentCase.status !== 'HELD' || !currentCase.shelterId) {
        return false;
      }
      const site = this.sites.get(currentCase.shelterId);
      if (!site) return false;

      try {
        const result = expireHold(currentCase, site, nowIso);
        const updatedCase: StoredCase = {
          ...result.nextCase,
          ownerId: currentCase.ownerId,
          previousShelterId: result.previousShelterId ?? currentCase.previousShelterId,
        };
        this.cases.set(updatedCase.id, updatedCase);
        if (result.nextSite) {
          this.sites.set(result.nextSite.id, { ...result.nextSite });
        }
        const list = this.events.get(updatedCase.id) ?? [];
        list.push({
          ...result.event,
          version: updatedCase.version,
          actorRef: 'SYSTEM',
          correlationId,
          previousShelterId: result.previousShelterId,
        });
        this.events.set(updatedCase.id, list);
        return true;
      } catch {
        return false;
      }
    });
  }

  async seedDemoData(sites: Site[], reset: boolean): Promise<{ seeded: boolean; count: number }> {
    return this.withLock(() => {
      if (this.sites.size > 0 && !reset) {
        return { seeded: false, count: this.sites.size };
      }
      if (reset) {
        this.sites.clear();
        this.cases.clear();
        this.events.clear();
        this.idempotency.clear();
      }
      for (const s of sites) {
        this.sites.set(s.id, { ...s });
      }
      return { seeded: true, count: sites.length };
    });
  }
}
