import { randomUUID } from 'node:crypto';
import express, { type Response } from 'express';
import {
  AcceptCaseBodySchema,
  AcknowledgeCaseBodySchema,
  AdmitCaseBodySchema,
  CancelCaseBodySchema,
  DeclineCaseBodySchema,
  DepartCaseBodySchema,
  ExtractBodySchema,
  IntakeSchema,
  LoginBodySchema,
  RefreshSiteBodySchema,
  RequestCaseBodySchema,
  RevokeCaseBodySchema,
  SuggestBodySchema,
  WithdrawCaseBodySchema,
  type Case,
  type CaseEvent,
} from '@raahi/contracts';
import {
  acknowledgeReview,
  acceptRequest,
  admitCase,
  cancelCase,
  createCaseRecord,
  declineRequest,
  departCase,
  DomainError,
  rankCandidates,
  requestShelter,
  revokeHold,
  withdrawRequest,
} from '@raahi/domain';
import { AiServiceError, type AiService } from '../ai/service.js';
import type { UserDirectory } from '../auth/users.js';
import type { AppConfig } from '../config.js';
import {
  authenticateSession,
  generateToken,
  requireAllowedOrigin,
  requireCsrf,
  requireIdempotencyKey,
  requireRole,
  sendError,
  SESSION_COOKIE_NAME,
  sha256Hex,
  validateBody,
  type AuthenticatedRequest,
} from '../middleware/security.js';
import type { RaahiRepository, StoredCase } from '../storage/repository.js';

function toPublicCase(c: StoredCase): Case {
  const out: Case = {
    id: c.id,
    zone: c.zone,
    adults: c.adults,
    children: c.children,
    stepFree: c.stepFree,
    version: c.version,
    status: c.status,
    consentAt: c.consentAt,
    updatedAt: c.updatedAt,
  };
  if (c.shelterId !== undefined) out.shelterId = c.shelterId;
  if (c.holdId !== undefined) out.holdId = c.holdId;
  if (c.expiresAt !== undefined) out.expiresAt = c.expiresAt;
  if (c.followUpAt !== undefined) out.followUpAt = c.followUpAt;
  if (c.requestedAt !== undefined) out.requestedAt = c.requestedAt;
  return out;
}

async function expireIfDue(
  repo: RaahiRepository,
  c: StoredCase,
  nowIso: string,
  correlationId: string
): Promise<StoredCase> {
  if (c.status === 'HELD' && c.expiresAt && Date.parse(nowIso) >= Date.parse(c.expiresAt)) {
    const expired = await repo.expireHoldSystem(c.id, nowIso, correlationId);
    if (expired) {
      const refreshed = await repo.getCase(c.id);
      if (refreshed) return refreshed;
    }
  }
  return c;
}

function canReadCase(session: NonNullable<AuthenticatedRequest['session']>, c: StoredCase): boolean {
  if (session.role === 'COORDINATOR') return true;
  if (session.role === 'VOLUNTEER') return c.ownerId === session.userId;
  if (session.role === 'OPERATOR') {
    return (
      c.shelterId === session.siteId &&
      (c.status === 'PENDING' || c.status === 'HELD' || c.status === 'EN_ROUTE')
    );
  }
  return false;
}

export function createApiRouter(deps: {
  config: AppConfig;
  repo: RaahiRepository;
  users: UserDirectory;
  ai: AiService;
  now?: () => string;
}) {
  const { config, repo, users, ai } = deps;
  const getNow = deps.now ?? (() => new Date().toISOString());
  const router = express.Router();

  const auth = authenticateSession(config, repo);
  const csrf = requireCsrf(config);
  const idemp = requireIdempotencyKey();
  const originCheck = requireAllowedOrigin(config);

  router.get('/healthz', (_req, res: Response) => {
    res.json({ ok: true });
  });

  // Session endpoints
  router.post(
    '/session',
    originCheck,
    validateBody(LoginBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const { username, password } = req.body as { username: string; password: string };
        const account = await users.verify(username, password);
        if (!account) {
          sendError(res, 401, 'INVALID_CREDENTIALS', 'Invalid username or password', req.requestId);
          return;
        }
        const rawToken = generateToken();
        const csrfToken = generateToken();
        const tokenDigest = sha256Hex(rawToken, config.sessionSecret);
        const csrfDigest = sha256Hex(csrfToken, config.sessionSecret);
        const expiresAt = new Date(Date.parse(getNow()) + 12 * 60 * 60_000).toISOString();

        await repo.createSession({
          tokenDigest,
          userId: account.userId,
          role: account.role,
          siteId: account.siteId,
          csrfDigest,
          expiresAt,
        });

        res.cookie(SESSION_COOKIE_NAME, rawToken, {
          httpOnly: true,
          sameSite: 'lax',
          secure: req.secure,
          path: '/',
          maxAge: 12 * 60 * 60 * 1000,
        });

        const payload: { role: typeof account.role; csrfToken: string; siteId?: string } = {
          role: account.role,
          csrfToken,
        };
        if (account.siteId) payload.siteId = account.siteId;
        res.json(payload);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/session', auth, (req: AuthenticatedRequest, res: Response) => {
    const session = req.session!;
    // Issue a fresh CSRF token bound to the current session? Wait: we store csrfDigest.
    // On GET /session we return a rotated csrfToken or keep the one from cookie/session.
    // Better: rotate csrfToken on GET /session if needed, or store csrfToken only in session?
    // Wait: 03_ENGINEERING.md stores csrfDigest in DynamoDB, so on GET /session we can issue a fresh csrfToken and update session if we want, OR return a placeholder?
    // No! If the user reloads the page, the SPA calls GET /api/v1/session to get { role, csrfToken, siteId }.
    // If we rotate csrfToken on GET /session and update csrfDigest in repo, then page reload works seamlessly!
    const csrfToken = generateToken();
    const csrfDigest = sha256Hex(csrfToken, config.sessionSecret);
    repo
      .createSession({
        ...session,
        csrfDigest,
      })
      .then(() => {
        const payload: { role: typeof session.role; csrfToken: string; siteId?: string } = {
          role: session.role,
          csrfToken,
        };
        if (session.siteId) payload.siteId = session.siteId;
        res.json(payload);
      })
      .catch((err) => {
        sendError(res, 503, 'SERVICE_UNAVAILABLE', String(err), req.requestId);
      });
  });

  router.delete(
    '/session',
    originCheck,
    auth,
    csrf,
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        await repo.deleteSession(req.session!.tokenDigest);
        res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );

  // Extract (Volunteer, synthetic only)
  router.post(
    '/extract',
    originCheck,
    auth,
    csrf,
    requireRole('VOLUNTEER'),
    validateBody(ExtractBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const { text } = req.body as { text: string };
        const result = await ai.extractIntake(text);
        res.json(result);
      } catch (err) {
        if (err instanceof DomainError) {
          next(err);
          return;
        }
        if (err instanceof AiServiceError && err.code === 'RATE_LIMITED') {
          sendError(res, 429, 'RATE_LIMITED', 'Drafting assistant rate-limited; use manual form', req.requestId);
          return;
        }
        sendError(res, 503, 'AI_UNAVAILABLE', 'Drafting assistant unavailable; use manual form', req.requestId);
      }
    }
  );

  // Create case (Volunteer)
  router.post(
    '/cases',
    originCheck,
    auth,
    csrf,
    requireRole('VOLUNTEER'),
    idemp,
    validateBody(IntakeSchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const nowIso = getNow();
        const id = `c-${randomUUID().slice(0, 8)}`;
        const { caseRecord, event } = createCaseRecord(id, req.body, nowIso);
        const stored: StoredCase = {
          ...caseRecord,
          ownerId: req.session!.userId,
        };
        const { receipt } = await repo.createCaseWithIdempotency({
          userId: req.session!.userId,
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseRecord: stored,
          event,
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // List cases (scoped)
  router.get('/cases', auth, async (req: AuthenticatedRequest, res: Response, next) => {
    try {
      const session = req.session!;
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const nowIso = getNow();

      const filter =
        session.role === 'VOLUNTEER'
          ? { ownerId: session.userId }
          : session.role === 'OPERATOR'
            ? { shelterId: session.siteId }
            : {};

      const page = await repo.listCasesScoped(filter, cursor);
      const checked: StoredCase[] = [];
      for (const c of page.items) {
        const updated = await expireIfDue(repo, c, nowIso, req.requestId);
        if (canReadCase(session, updated)) {
          checked.push(updated);
        }
      }
      res.json({
        items: checked.map(toPublicCase),
        nextCursor: page.nextCursor,
      });
    } catch (err) {
      next(err);
    }
  });

  // Get case (scoped)
  router.get('/cases/:id', auth, async (req: AuthenticatedRequest, res: Response, next) => {
    try {
      const session = req.session!;
      const caseId = String(req.params.id);
      const found = await repo.getCase(caseId);
      if (!found) {
        sendError(res, 404, 'NOT_FOUND', 'Case not found', req.requestId);
        return;
      }
      const current = await expireIfDue(repo, found, getNow(), req.requestId);
      if (!canReadCase(session, current)) {
        sendError(res, 404, 'NOT_FOUND', 'Case not found', req.requestId);
        return;
      }
      res.json(toPublicCase(current));
    } catch (err) {
      next(err);
    }
  });

  // Case events (Coordinator or owner Volunteer)
  router.get('/cases/:id/events', auth, async (req: AuthenticatedRequest, res: Response, next) => {
    try {
      const session = req.session!;
      if (session.role !== 'COORDINATOR' && session.role !== 'VOLUNTEER') {
        sendError(res, 404, 'NOT_FOUND', 'Case not found', req.requestId);
        return;
      }
      const caseId = String(req.params.id);
      const found = await repo.getCase(caseId);
      if (!found || (session.role === 'VOLUNTEER' && found.ownerId !== session.userId)) {
        sendError(res, 404, 'NOT_FOUND', 'Case not found', req.requestId);
        return;
      }
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const page = await repo.listCaseEvents(caseId, cursor);
      const items: CaseEvent[] = page.items.map((e) => {
        const ev: CaseEvent = {
          role: e.role,
          action: e.action,
          at: e.at,
          from: e.from,
          to: e.to,
        };
        if (e.reasonCode) ev.reasonCode = e.reasonCode;
        if (e.shelterId) ev.shelterId = e.shelterId;
        return ev;
      });
      res.json({ items, nextCursor: page.nextCursor });
    } catch (err) {
      next(err);
    }
  });

  // Candidates (Coordinator)
  router.get(
    '/cases/:id/candidates',
    auth,
    requireRole('COORDINATOR'),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const found = await repo.getCase(caseId);
        if (!found) {
          sendError(res, 404, 'NOT_FOUND', 'Case not found', req.requestId);
          return;
        }
        const current = await expireIfDue(repo, found, getNow(), req.requestId);
        const sitesPage = await repo.listSites();
        const ranked = rankCandidates(current, sitesPage.items, getNow(), config.freshMinutes);
        res.json({ items: ranked, nextCursor: null });
      } catch (err) {
        next(err);
      }
    }
  );

  // Suggest (Coordinator, optional read-only AI)
  router.post(
    '/cases/:id/suggest',
    originCheck,
    auth,
    csrf,
    requireRole('COORDINATOR'),
    validateBody(SuggestBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion } = req.body as { caseVersion: number };
        const found = await repo.getCase(caseId);
        if (!found) {
          sendError(res, 404, 'NOT_FOUND', 'Case not found', req.requestId);
          return;
        }
        const nowIso = getNow();
        const current = await expireIfDue(repo, found, nowIso, req.requestId);
        if (current.version !== caseVersion) {
          sendError(res, 409, 'STALE_VERSION', 'Case version changed; refresh candidates', req.requestId);
          return;
        }
        const [sitesPage, eventsPage] = await Promise.all([
          repo.listSites(),
          repo.listCaseEvents(caseId),
        ]);
        const rejectedSiteIds = Array.from(
          new Set(
            eventsPage.items
              .filter((e) => (e.action === 'decline' || e.action === 'revoke') && Boolean(e.shelterId))
              .map((e) => e.shelterId!)
          )
        );
        const ranked = rankCandidates(current, sitesPage.items, nowIso, config.freshMinutes);
        const suggestion = await ai.suggestCandidate(current, ranked, {
          nowIso,
          freshMinutes: config.freshMinutes,
          rejectedSiteIds,
        });
        res.json(suggestion);
      } catch (err) {
        next(err);
      }
    }
  );

  // List sites (Coordinator or assigned Operator)
  router.get(
    '/sites',
    auth,
    requireRole('COORDINATOR', 'OPERATOR'),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const session = req.session!;
        if (session.role === 'OPERATOR') {
          const site = session.siteId ? await repo.getSite(session.siteId) : null;
          res.json({ items: site ? [site] : [], nextCursor: null });
          return;
        }
        const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
        const page = await repo.listSites(cursor);
        res.json(page);
      } catch (err) {
        next(err);
      }
    }
  );

  // Refresh site (Assigned Operator)
  router.patch(
    '/sites/:id',
    originCheck,
    auth,
    csrf,
    requireRole('OPERATOR'),
    idemp,
    validateBody(RefreshSiteBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const siteId = String(req.params.id);
        if (req.session!.siteId !== siteId) {
          sendError(res, 403, 'FORBIDDEN', 'Not assigned to this shelter', req.requestId);
          return;
        }
        const { siteVersion, occupied, accepting } = req.body as {
          siteVersion: number;
          occupied: number;
          accepting: boolean;
        };
        const { receipt } = await repo.refreshSiteWithIdempotency({
          userId: req.session!.userId,
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          siteId,
          expectedSiteVersion: siteVersion,
          occupied,
          accepting,
          nowIso: getNow(),
          correlationId: req.requestId,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Request shelter (Coordinator)
  router.post(
    '/cases/:id/request',
    originCheck,
    auth,
    csrf,
    requireRole('COORDINATOR'),
    idemp,
    validateBody(RequestCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, siteId } = req.body as { caseVersion: number; siteId: string };
        const nowIso = getNow();
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'COORDINATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          requireSite: true,
          siteIdOverride: siteId,
          compute: (currentCase, currentSite) =>
            requestShelter(currentCase, caseVersion, currentSite!, nowIso, config.freshMinutes),
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Withdraw request (Coordinator)
  router.post(
    '/cases/:id/withdraw',
    originCheck,
    auth,
    csrf,
    requireRole('COORDINATOR'),
    idemp,
    validateBody(WithdrawCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, reasonCode } = req.body as {
          caseVersion: number;
          reasonCode: 'TIMEOUT' | 'CHANGE';
        };
        const nowIso = getNow();
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'COORDINATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          compute: (currentCase) => withdrawRequest(currentCase, caseVersion, reasonCode, nowIso),
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Decline request (Assigned Operator)
  router.post(
    '/cases/:id/decline',
    originCheck,
    auth,
    csrf,
    requireRole('OPERATOR'),
    idemp,
    validateBody(DeclineCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, reasonCode } = req.body as {
          caseVersion: number;
          reasonCode: 'FULL' | 'INCOMPATIBLE' | 'PAUSED';
        };
        const nowIso = getNow();
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'OPERATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          compute: (currentCase) => {
            if (currentCase.shelterId !== req.session!.siteId) {
              throw new DomainError('FORBIDDEN', 'Not assigned to this shelter', 403);
            }
            return declineRequest(currentCase, caseVersion, reasonCode, nowIso);
          },
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Accept request (Assigned Operator)
  router.post(
    '/cases/:id/accept',
    originCheck,
    auth,
    csrf,
    requireRole('OPERATOR'),
    idemp,
    validateBody(AcceptCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, siteVersion } = req.body as {
          caseVersion: number;
          siteVersion: number;
        };
        const nowIso = getNow();
        const holdId = `h-${randomUUID().slice(0, 8)}`;
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'OPERATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          requireSite: true,
          expectedSiteVersion: siteVersion,
          compute: (currentCase, currentSite) => {
            if (currentCase.shelterId !== req.session!.siteId) {
              throw new DomainError('FORBIDDEN', 'Not assigned to this shelter', 403);
            }
            return acceptRequest(
              currentCase,
              caseVersion,
              currentSite!,
              siteVersion,
              holdId,
              nowIso,
              config.holdMinutes,
              config.freshMinutes
            );
          },
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Depart (Coordinator)
  router.post(
    '/cases/:id/depart',
    originCheck,
    auth,
    csrf,
    requireRole('COORDINATOR'),
    idemp,
    validateBody(DepartCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, holdId } = req.body as { caseVersion: number; holdId: string };
        const nowIso = getNow();
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'COORDINATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          compute: (currentCase) => departCase(currentCase, caseVersion, holdId, nowIso),
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Revoke (Assigned Operator)
  router.post(
    '/cases/:id/revoke',
    originCheck,
    auth,
    csrf,
    requireRole('OPERATOR'),
    idemp,
    validateBody(RevokeCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, holdId, reasonCode } = req.body as {
          caseVersion: number;
          holdId: string;
          reasonCode: 'FACILITY_ISSUE' | 'CAPACITY_LOSS';
        };
        const nowIso = getNow();
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'OPERATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          requireSite: true,
          compute: (currentCase, currentSite) => {
            if (currentCase.shelterId !== req.session!.siteId) {
              throw new DomainError('FORBIDDEN', 'Not assigned to this shelter', 403);
            }
            return revokeHold(currentCase, caseVersion, currentSite!, holdId, reasonCode, nowIso);
          },
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Acknowledge review (Coordinator)
  router.post(
    '/cases/:id/acknowledge',
    originCheck,
    auth,
    csrf,
    requireRole('COORDINATOR'),
    idemp,
    validateBody(AcknowledgeCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion } = req.body as { caseVersion: number };
        const nowIso = getNow();
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'COORDINATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          compute: (currentCase) => acknowledgeReview(currentCase, caseVersion, nowIso),
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Admit (Assigned Operator)
  router.post(
    '/cases/:id/admit',
    originCheck,
    auth,
    csrf,
    requireRole('OPERATOR'),
    idemp,
    validateBody(AdmitCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, holdId } = req.body as { caseVersion: number; holdId: string };
        const nowIso = getNow();
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: req.session!.userId,
          actorRole: 'OPERATOR',
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          requireSite: true,
          compute: (currentCase, currentSite) => {
            if (currentCase.shelterId !== req.session!.siteId) {
              throw new DomainError('FORBIDDEN', 'Not assigned to this shelter', 403);
            }
            return admitCase(currentCase, caseVersion, currentSite!, holdId, nowIso);
          },
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  // Cancel (Owner Volunteer or Coordinator)
  router.post(
    '/cases/:id/cancel',
    originCheck,
    auth,
    csrf,
    requireRole('VOLUNTEER', 'COORDINATOR'),
    idemp,
    validateBody(CancelCaseBodySchema),
    async (req: AuthenticatedRequest, res: Response, next) => {
      try {
        const caseId = String(req.params.id);
        const { caseVersion, reasonCode, followUpConfirmed } = req.body as {
          caseVersion: number;
          reasonCode: 'CONSENT_WITHDRAWN' | 'OTHER_SUPPORT' | 'DECLINED';
          followUpConfirmed: boolean;
        };
        const nowIso = getNow();
        const session = req.session!;
        const { receipt } = await repo.mutateCaseWithIdempotency({
          userId: session.userId,
          actorRole: session.role,
          idempotencyKey: req.idempotencyKey!,
          requestDigest: req.requestDigest!,
          caseId,
          expectedCaseVersion: caseVersion,
          compute: (currentCase, currentSite) => {
            if (session.role === 'VOLUNTEER' && currentCase.ownerId !== session.userId) {
              throw new DomainError('NOT_FOUND', 'Case not found', 404);
            }
            return cancelCase(
              currentCase,
              caseVersion,
              session.role,
              reasonCode,
              followUpConfirmed,
              nowIso,
              currentSite
            );
          },
          correlationId: req.requestId,
          nowIso,
        });
        res.json(receipt);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
