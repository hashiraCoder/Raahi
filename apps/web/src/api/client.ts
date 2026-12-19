import type {
  AcceptCaseBody,
  AcknowledgeCaseBody,
  AdmitCaseBody,
  ApiErrorBody,
  CancelCaseBody,
  Candidate,
  Case,
  CaseEvent,
  DeclineCaseBody,
  DepartCaseBody,
  Extraction,
  Intake,
  Receipt,
  RefreshSiteBody,
  RequestCaseBody,
  RevokeCaseBody,
  Session,
  Site,
  SuggestResponse,
  WithdrawCaseBody,
} from '@raahi/contracts';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly requestId: string;

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.status = status;
    this.code = body.code;
    this.requestId = body.requestId;
  }
}

let csrfToken = '';

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function requestJson<T>(
  method: string,
  path: string,
  body?: unknown,
  idempotencyKey?: string
): Promise<T> {
  const headers: Record<string, string> = {};
  if (csrfToken && method !== 'GET') {
    headers['X-CSRF-Token'] = csrfToken;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    let errBody: ApiErrorBody = {
      code: res.status === 503 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED',
      message: `Request failed (${res.status})`,
      requestId: res.headers.get('X-Request-Id') ?? 'unknown',
    };
    try {
      errBody = (await res.json()) as ApiErrorBody;
    } catch {
      // keep fallback
    }
    throw new ApiClientError(res.status, errBody);
  }
  return (await res.json()) as T;
}

export const api = {
  async login(username: string, password: string): Promise<Session> {
    const s = await requestJson<Session>('POST', '/session', { username, password });
    setCsrfToken(s.csrfToken);
    return s;
  },
  async getSession(): Promise<Session> {
    const s = await requestJson<Session>('GET', '/session');
    setCsrfToken(s.csrfToken);
    return s;
  },
  async logout(): Promise<void> {
    await requestJson<{ ok: boolean }>('DELETE', '/session');
    setCsrfToken('');
  },
  extract(text: string): Promise<Extraction> {
    return requestJson<Extraction>('POST', '/extract', { text });
  },
  createCase(intake: Intake, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', '/cases', intake, key);
  },
  listCases(): Promise<{ items: Case[]; nextCursor: string | null }> {
    return requestJson<{ items: Case[]; nextCursor: string | null }>('GET', '/cases');
  },
  getCase(id: string): Promise<Case> {
    return requestJson<Case>('GET', `/cases/${encodeURIComponent(id)}`);
  },
  getEvents(id: string): Promise<{ items: CaseEvent[]; nextCursor: string | null }> {
    return requestJson<{ items: CaseEvent[]; nextCursor: string | null }>(
      'GET',
      `/cases/${encodeURIComponent(id)}/events`
    );
  },
  getCandidates(id: string): Promise<{ items: Candidate[]; nextCursor: string | null }> {
    return requestJson<{ items: Candidate[]; nextCursor: string | null }>(
      'GET',
      `/cases/${encodeURIComponent(id)}/candidates`
    );
  },
  suggest(id: string, caseVersion: number): Promise<SuggestResponse> {
    return requestJson<SuggestResponse>(
      'POST',
      `/cases/${encodeURIComponent(id)}/suggest`,
      { caseVersion }
    );
  },
  listSites(): Promise<{ items: Site[]; nextCursor: string | null }> {
    return requestJson<{ items: Site[]; nextCursor: string | null }>('GET', '/sites');
  },
  refreshSite(siteId: string, body: RefreshSiteBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('PATCH', `/sites/${encodeURIComponent(siteId)}`, body, key);
  },
  requestCase(id: string, body: RequestCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/request`, body, key);
  },
  withdrawCase(id: string, body: WithdrawCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/withdraw`, body, key);
  },
  declineCase(id: string, body: DeclineCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/decline`, body, key);
  },
  acceptCase(id: string, body: AcceptCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/accept`, body, key);
  },
  departCase(id: string, body: DepartCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/depart`, body, key);
  },
  revokeCase(id: string, body: RevokeCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/revoke`, body, key);
  },
  acknowledgeCase(id: string, body: AcknowledgeCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/acknowledge`, body, key);
  },
  admitCase(id: string, body: AdmitCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/admit`, body, key);
  },
  cancelCase(id: string, body: CancelCaseBody, key: string): Promise<Receipt> {
    return requestJson<Receipt>('POST', `/cases/${encodeURIComponent(id)}/cancel`, body, key);
  },
};
