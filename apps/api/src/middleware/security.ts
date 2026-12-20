import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DomainError } from '@raahi/domain';
import type { Role } from '@raahi/contracts';
import type { AppConfig } from '../config.js';
import type { RaahiRepository, SessionRecord } from '../storage/repository.js';

export const SESSION_COOKIE_NAME = 'raahi_session';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      session?: SessionRecord;
      idempotencyKey?: string;
      requestDigest?: string;
    }
  }
}

export type AuthenticatedRequest = Request;

export function sha256Hex(input: string, secret = ''): string {
  return createHash('sha256').update(secret + input).digest('hex');
}

export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

export function canonicalDigest(method: string, path: string, body: unknown): string {
  const payload = JSON.stringify({ method: method.toUpperCase(), path, body: body ?? null });
  return sha256Hex(payload);
}

export function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  requestId: string
): void {
  res.status(statusCode).json({
    code,
    message: message.slice(0, 128),
    requestId,
  });
}

export function attachRequestContext() {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Permissions-Policy', 'microphone=(self)');
    res.setHeader('Date', new Date().toUTCString());
    next();
  };
}

export function requireAllowedOrigin(config: AppConfig) {
  const configuredOrigins = config.allowedOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const allowed = new Set([
    ...configuredOrigins,
    `http://127.0.0.1:${config.port}`,
    `http://localhost:${config.port}`,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    const host = req.get('host');
    const sameOrigin = host ? `${req.protocol}://${host}` : null;
    if (origin && !allowed.has(origin) && origin !== sameOrigin) {
      sendError(res, 403, 'FORBIDDEN_ORIGIN', 'Origin not permitted', req.requestId);
      return;
    }
    next();
  };
}

export function authenticateSession(config: AppConfig, repo: RaahiRepository) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      if (!token) {
        sendError(res, 401, 'UNAUTHORIZED', 'Authentication required', req.requestId);
        return;
      }
      const tokenDigest = sha256Hex(token, config.sessionSecret);
      const session = await repo.getSession(tokenDigest);
      if (!session || Date.parse(session.expiresAt) <= Date.now()) {
        if (session) {
          await repo.deleteSession(tokenDigest);
        }
        sendError(res, 401, 'SESSION_EXPIRED', 'Session expired, please sign in again', req.requestId);
        return;
      }
      req.session = session;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...roles: Role[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.session) {
      sendError(res, 401, 'UNAUTHORIZED', 'Authentication required', req.requestId);
      return;
    }
    if (!roles.includes(req.session.role)) {
      sendError(res, 403, 'FORBIDDEN', 'Role not permitted for this action', req.requestId);
      return;
    }
    next();
  };
}

export function requireCsrf(config: AppConfig) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.session) {
      sendError(res, 401, 'UNAUTHORIZED', 'Authentication required', req.requestId);
      return;
    }
    const headerToken = req.header('X-CSRF-Token');
    if (!headerToken || headerToken.length > 128) {
      sendError(res, 403, 'CSRF_INVALID', 'Missing or invalid CSRF token', req.requestId);
      return;
    }
    const candidate = Buffer.from(sha256Hex(headerToken, config.sessionSecret), 'hex');
    const expected = Buffer.from(req.session.csrfDigest, 'hex');
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
      sendError(res, 403, 'CSRF_INVALID', 'Invalid CSRF token', req.requestId);
      return;
    }
    next();
  };
}

export function requireIdempotencyKey() {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const key = req.header('Idempotency-Key');
    if (!key || key.length < 1 || key.length > 128) {
      sendError(res, 422, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required', req.requestId);
      return;
    }
    req.idempotencyKey = key;
    req.requestDigest = canonicalDigest(req.method, req.baseUrl + req.path, req.body);
    next();
  };
}

export interface SafeParseSchema<T> {
  safeParse(
    data: unknown
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: Array<{ path: Array<string | number>; message: string }> } };
}

export function validateBody<T>(schema: SafeParseSchema<T>) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const msg = firstIssue
        ? `${firstIssue.path.join('.') || 'body'}: ${firstIssue.message}`
        : 'Invalid request payload';
      sendError(res, 422, 'VALIDATION_ERROR', msg, req.requestId);
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function errorHandler() {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const requestId = req.requestId ?? 'unknown';
    if (err instanceof DomainError) {
      sendError(res, err.statusCode, err.code, err.message, requestId);
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      sendError(res, 422, 'INVALID_JSON', 'Malformed JSON body', requestId);
      return;
    }
    console.error(`[${requestId}] Unhandled error:`, err instanceof Error ? err.message : err);
    sendError(res, 503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable', requestId);
  };
}
