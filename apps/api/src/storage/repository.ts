import type { Case, CaseEvent, CaseStatus, Receipt, Role, Site } from '@raahi/contracts';
import type { TransitionResult } from '@raahi/domain';

export interface SessionRecord {
  tokenDigest: string;
  userId: string;
  role: Role;
  siteId?: string;
  csrfDigest: string;
  expiresAt: string;
}

export interface StoredCase extends Case {
  ownerId: string;
  previousShelterId?: string;
}

export interface StoredEvent extends CaseEvent {
  version: number;
  actorRef: string;
  correlationId: string;
  previousShelterId?: string;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface MutationResult {
  receipt: Receipt;
  replayed: boolean;
}

export interface CreateCaseParams {
  userId: string;
  idempotencyKey: string;
  requestDigest: string;
  caseRecord: StoredCase;
  event: CaseEvent;
  correlationId: string;
  nowIso: string;
}

export interface MutateCaseParams {
  userId: string;
  actorRole: Role;
  idempotencyKey: string;
  requestDigest: string;
  caseId: string;
  expectedCaseVersion: number;
  requireSite?: boolean;
  siteIdOverride?: string;
  expectedSiteVersion?: number;
  compute: (currentCase: StoredCase, currentSite?: Site) => TransitionResult;
  correlationId: string;
  nowIso: string;
}

export interface RefreshSiteParams {
  userId: string;
  idempotencyKey: string;
  requestDigest: string;
  siteId: string;
  expectedSiteVersion: number;
  occupied: number;
  accepting: boolean;
  nowIso: string;
  correlationId: string;
}

export interface CaseListFilter {
  ownerId?: string;
  shelterId?: string;
  status?: CaseStatus;
}

export interface RaahiRepository {
  readonly name: string;
  createSession(session: SessionRecord): Promise<void>;
  getSession(tokenDigest: string): Promise<SessionRecord | null>;
  deleteSession(tokenDigest: string): Promise<void>;

  listSites(cursor?: string): Promise<Paginated<Site>>;
  getSite(siteId: string): Promise<Site | null>;

  listCasesScoped(filter: CaseListFilter, cursor?: string): Promise<Paginated<StoredCase>>;
  getCase(caseId: string): Promise<StoredCase | null>;
  listCaseEvents(caseId: string, cursor?: string): Promise<Paginated<StoredEvent>>;

  createCaseWithIdempotency(params: CreateCaseParams): Promise<MutationResult>;
  mutateCaseWithIdempotency(params: MutateCaseParams): Promise<MutationResult>;
  refreshSiteWithIdempotency(params: RefreshSiteParams): Promise<MutationResult>;

  listDueHolds(nowIso: string): Promise<StoredCase[]>;
  expireHoldSystem(caseId: string, nowIso: string, correlationId: string): Promise<boolean>;

  seedDemoData(sites: Site[], reset: boolean): Promise<{ seeded: boolean; count: number }>;
  close?(): Promise<void>;
}
