import { DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { Receipt, Site } from '@raahi/contracts';
import { DomainError, expireHold, groupSize, refreshSiteCounts } from '@raahi/domain';
import type { AppConfig } from '../config.js';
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

const PAGE_LIMIT = 50;

function padVersion(v: number): string {
  return String(v).padStart(8, '0');
}

function padDistance(d: number): string {
  return String(d).padStart(8, '0');
}

function encodeCursor(key: Record<string, unknown> | undefined): string | null {
  if (!key) return null;
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): Record<string, unknown> | undefined {
  if (!cursor) return undefined;
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientDynamoError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof TransactionCanceledException) {
    return Boolean(
      err.CancellationReasons?.some((r) => r.Code === 'TransactionConflict')
    );
  }
  const name = (err as { name?: string }).name ?? '';
  return (
    name === 'ProvisionedThroughputExceededException' ||
    name === 'InternalServerError' ||
    name === 'RequestLimitExceeded' ||
    name === 'ServiceUnavailable' ||
    name === 'TransactionConflictException'
  );
}

export class DynamoRepository implements RaahiRepository {
  public readonly name = 'dynamodb';
  private readonly client: DynamoDBClient;
  private readonly doc: DynamoDBDocumentClient;
  private readonly tableName: string;
  private readonly tenantPrefix: string;

  constructor(config: AppConfig) {
    this.tableName = config.tableName;
    this.tenantPrefix = `TENANT#${config.tenantId}#`;
    this.client = new DynamoDBClient({
      region: config.awsRegion,
      endpoint: config.dynamodbEndpoint || undefined,
      credentials: config.dynamodbEndpoint
        ? {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'dummy',
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'dummy',
          }
        : undefined,
    });
    this.doc = DynamoDBDocumentClient.from(this.client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  private pk(kind: 'CASE' | 'SITE' | 'USER' | 'SESSION', id: string): string {
    return `${this.tenantPrefix}${kind}#${id}`;
  }

  private toStoredCase(item: Record<string, unknown>): StoredCase {
    const c: StoredCase = {
      id: item.id as string,
      zone: item.zone as StoredCase['zone'],
      adults: item.adults as number,
      children: item.children as number,
      stepFree: item.stepFree as boolean,
      version: item.version as number,
      status: item.status as StoredCase['status'],
      consentAt: item.consentAt as string,
      updatedAt: item.updatedAt as string,
      ownerId: item.ownerId as string,
    };
    if (typeof item.shelterId === 'string') c.shelterId = item.shelterId;
    if (typeof item.holdId === 'string') c.holdId = item.holdId;
    if (typeof item.expiresAt === 'string') c.expiresAt = item.expiresAt;
    if (typeof item.followUpAt === 'string') c.followUpAt = item.followUpAt;
    if (typeof item.requestedAt === 'string') c.requestedAt = item.requestedAt;
    if (typeof item.previousShelterId === 'string') c.previousShelterId = item.previousShelterId;
    return c;
  }

  private toSite(item: Record<string, unknown>): Site {
    return {
      id: item.id as string,
      label: item.label as string,
      ...(typeof item.zone === 'string' ? { zone: item.zone as Site['zone'] } : {}),
      family: item.family as boolean,
      stepFree: item.stepFree as boolean,
      accepting: item.accepting as boolean,
      capacity: item.capacity as number,
      occupied: item.occupied as number,
      reserved: item.reserved as number,
      reportedAt: (item.reportedAt as string | null) ?? null,
      distanceM: item.distanceM as number,
      version: item.version as number,
    };
  }

  private async getIdemp(
    userId: string,
    key: string,
    requestDigest: string,
    nowIso: string
  ): Promise<Receipt | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: this.pk('USER', userId), SK: `IDEMP#${key}` },
        ConsistentRead: true,
      })
    );
    if (!res.Item) return null;
    const ttl = res.Item.ttl as number | undefined;
    if (ttl && Math.floor(Date.parse(nowIso) / 1000) > ttl) {
      return null;
    }
    if (res.Item.requestDigest !== requestDigest) {
      throw new DomainError('KEY_REUSED', 'Idempotency key reused with different payload', 409);
    }
    return res.Item.receipt as Receipt;
  }

  private async runTransact(input: TransactWriteCommandInput): Promise<void> {
    let attempt = 0;
    while (true) {
      try {
        await this.doc.send(new TransactWriteCommand(input));
        return;
      } catch (err) {
        if (attempt < 2 && isTransientDynamoError(err)) {
          attempt += 1;
          await sleep(20 + Math.floor(Math.random() * 40));
          continue;
        }
        throw err;
      }
    }
  }

  async createSession(session: SessionRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: this.pk('SESSION', session.tokenDigest),
          SK: 'META',
          ...session,
          ttl: Math.floor(Date.parse(session.expiresAt) / 1000),
        },
      })
    );
  }

  async getSession(tokenDigest: string): Promise<SessionRecord | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: this.pk('SESSION', tokenDigest), SK: 'META' },
        ConsistentRead: true,
      })
    );
    if (!res.Item) return null;
    return {
      tokenDigest: res.Item.tokenDigest as string,
      userId: res.Item.userId as string,
      role: res.Item.role as SessionRecord['role'],
      siteId: res.Item.siteId as string | undefined,
      csrfDigest: res.Item.csrfDigest as string,
      expiresAt: res.Item.expiresAt as string,
    };
  }

  async deleteSession(tokenDigest: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: this.pk('SESSION', tokenDigest), SK: 'META' },
      })
    );
  }

  async listSites(cursor?: string): Promise<Paginated<Site>> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: {
          ':pk': `${this.tenantPrefix}SITE`,
        },
        Limit: PAGE_LIMIT,
        ExclusiveStartKey: decodeCursor(cursor),
      })
    );
    const items = (res.Items ?? []).map((item) => this.toSite(item));
    return { items, nextCursor: encodeCursor(res.LastEvaluatedKey) };
  }

  async getSite(siteId: string): Promise<Site | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: this.pk('SITE', siteId), SK: 'META' },
        ConsistentRead: true,
      })
    );
    return res.Item ? this.toSite(res.Item) : null;
  }

  async listCasesScoped(filter: CaseListFilter, cursor?: string): Promise<Paginated<StoredCase>> {
    const filterParts: string[] = [];
    const values: Record<string, unknown> = {
      ':pk': `${this.tenantPrefix}CASE`,
    };
    const names: Record<string, string> = {};

    if (filter.ownerId) {
      filterParts.push('ownerId = :ownerId');
      values[':ownerId'] = filter.ownerId;
    }
    if (filter.shelterId) {
      filterParts.push('shelterId = :shelterId');
      values[':shelterId'] = filter.shelterId;
    }
    if (filter.status) {
      filterParts.push('#status = :status');
      names['#status'] = 'status';
      values[':status'] = filter.status;
    }

    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        FilterExpression: filterParts.length > 0 ? filterParts.join(' AND ') : undefined,
        ExpressionAttributeNames: Object.keys(names).length > 0 ? names : undefined,
        ExpressionAttributeValues: values,
        ScanIndexForward: false,
        Limit: PAGE_LIMIT,
        ExclusiveStartKey: decodeCursor(cursor),
      })
    );
    const items = (res.Items ?? []).map((item) => this.toStoredCase(item));
    return { items, nextCursor: encodeCursor(res.LastEvaluatedKey) };
  }

  async getCase(caseId: string): Promise<StoredCase | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: this.pk('CASE', caseId), SK: 'META' },
        ConsistentRead: true,
      })
    );
    return res.Item ? this.toStoredCase(res.Item) : null;
  }

  async listCaseEvents(caseId: string, cursor?: string): Promise<Paginated<StoredEvent>> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: {
          ':pk': this.pk('CASE', caseId),
          ':sk': 'EVENT#',
        },
        ConsistentRead: true,
        ScanIndexForward: true,
        Limit: PAGE_LIMIT,
        ExclusiveStartKey: decodeCursor(cursor),
      })
    );
    const items = (res.Items ?? []).map((item) => ({
      role: item.role as StoredEvent['role'],
      action: item.action as string,
      at: item.at as string,
      reasonCode: item.reasonCode as string | undefined,
      from: (item.from as StoredEvent['from']) ?? null,
      to: item.to as StoredEvent['to'],
      version: item.version as number,
      actorRef: item.actorRef as string,
      correlationId: item.correlationId as string,
      previousShelterId: item.previousShelterId as string | undefined,
      shelterId: item.shelterId as string | undefined,
    }));
    return { items, nextCursor: encodeCursor(res.LastEvaluatedKey) };
  }

  async createCaseWithIdempotency(params: CreateCaseParams): Promise<MutationResult> {
    const existing = await this.getIdemp(
      params.userId,
      params.idempotencyKey,
      params.requestDigest,
      params.nowIso
    );
    if (existing) return { receipt: existing, replayed: true };

    const receipt: Receipt = {
      id: params.caseRecord.id,
      version: params.caseRecord.version,
      at: params.nowIso,
    };
    const ttl = Math.floor(Date.parse(params.nowIso) / 1000) + 24 * 60 * 60;

    try {
      await this.runTransact({
        TransactItems: [
          {
            Put: {
              TableName: this.tableName,
              Item: {
                PK: this.pk('CASE', params.caseRecord.id),
                SK: 'META',
                GSI1PK: `${this.tenantPrefix}CASE`,
                GSI1SK: `${params.caseRecord.updatedAt}#${params.caseRecord.id}`,
                ...params.caseRecord,
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          {
            Put: {
              TableName: this.tableName,
              Item: {
                PK: this.pk('CASE', params.caseRecord.id),
                SK: `EVENT#${padVersion(params.caseRecord.version)}`,
                ...params.event,
                version: params.caseRecord.version,
                actorRef: params.userId,
                correlationId: params.correlationId,
              },
              ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
            },
          },
          {
            Put: {
              TableName: this.tableName,
              Item: {
                PK: this.pk('USER', params.userId),
                SK: `IDEMP#${params.idempotencyKey}`,
                requestDigest: params.requestDigest,
                receipt,
                ttl,
              },
              ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
            },
          },
        ],
      });
      return { receipt, replayed: false };
    } catch (err) {
      if (err instanceof TransactionCanceledException) {
        const replay = await this.getIdemp(
          params.userId,
          params.idempotencyKey,
          params.requestDigest,
          params.nowIso
        );
        if (replay) return { receipt: replay, replayed: true };
        throw new DomainError('CONFLICT', 'Could not create case due to conflict', 409);
      }
      throw err;
    }
  }

  async mutateCaseWithIdempotency(params: MutateCaseParams): Promise<MutationResult> {
    const existing = await this.getIdemp(
      params.userId,
      params.idempotencyKey,
      params.requestDigest,
      params.nowIso
    );
    if (existing) return { receipt: existing, replayed: true };

    const currentCase = await this.getCase(params.caseId);
    if (!currentCase) {
      throw new DomainError('NOT_FOUND', 'Case not found', 404);
    }

    const targetSiteId = params.siteIdOverride ?? currentCase.shelterId;
    const currentSite = targetSiteId ? (await this.getSite(targetSiteId)) ?? undefined : undefined;
    if (params.requireSite && !currentSite) {
      throw new DomainError('SITE_NOT_FOUND', 'Linked shelter not found', 404);
    }

    const result = params.compute(currentCase, currentSite);
    const updatedCase: StoredCase = {
      ...result.nextCase,
      ownerId: currentCase.ownerId,
      previousShelterId: result.previousShelterId ?? currentCase.previousShelterId,
    };

    const receipt: Receipt = {
      id: updatedCase.id,
      version: updatedCase.version,
      at: params.nowIso,
    };
    const ttl = Math.floor(Date.parse(params.nowIso) / 1000) + 24 * 60 * 60;

    const caseItem: Record<string, unknown> = {
      PK: this.pk('CASE', updatedCase.id),
      SK: 'META',
      GSI1PK: `${this.tenantPrefix}CASE`,
      GSI1SK: `${updatedCase.updatedAt}#${updatedCase.id}`,
      ...updatedCase,
    };
    if (updatedCase.status === 'HELD' && updatedCase.expiresAt) {
      caseItem.GSI2PK = `${this.tenantPrefix}HELD`;
      caseItem.GSI2SK = `${updatedCase.expiresAt}#${updatedCase.id}`;
    }

    const transactItems: NonNullable<TransactWriteCommandInput['TransactItems']> = [
      {
        Put: {
          TableName: this.tableName,
          Item: caseItem,
          ConditionExpression: 'attribute_exists(PK) AND #version = :expectedVersion AND #status = :expectedStatus',
          ExpressionAttributeNames: {
            '#version': 'version',
            '#status': 'status',
          },
          ExpressionAttributeValues: {
            ':expectedVersion': params.expectedCaseVersion,
            ':expectedStatus': currentCase.status,
          },
        },
      },
      {
        Put: {
          TableName: this.tableName,
          Item: {
            PK: this.pk('CASE', updatedCase.id),
            SK: `EVENT#${padVersion(updatedCase.version)}`,
            ...result.event,
            version: updatedCase.version,
            actorRef: params.userId,
            correlationId: params.correlationId,
            previousShelterId: result.previousShelterId,
          },
          ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
        },
      },
      {
        Put: {
          TableName: this.tableName,
          Item: {
            PK: this.pk('USER', params.userId),
            SK: `IDEMP#${params.idempotencyKey}`,
            requestDigest: params.requestDigest,
            receipt,
            ttl,
          },
          ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
        },
      },
    ];

    if (result.nextSite && currentSite) {
      const n = groupSize(currentCase);
      const condParts = [
        'attribute_exists(PK)',
        '#version = :expectedSiteVersion',
        'occupied = :expectedOccupied',
        'reserved = :expectedReserved',
      ];
      const exprValues: Record<string, unknown> = {
        ':expectedSiteVersion': currentSite.version,
        ':expectedOccupied': currentSite.occupied,
        ':expectedReserved': currentSite.reserved,
        ':nextVersion': result.nextSite.version,
        ':nextOccupied': result.nextSite.occupied,
        ':nextReserved': result.nextSite.reserved,
        ':nextAccepting': result.nextSite.accepting,
      };
      const exprNames: Record<string, string> = { '#version': 'version' };
      if (result.event.action === 'accept') {
        condParts.push('accepting = :trueVal');
        condParts.push('#capacity >= :minCap');
        exprNames['#capacity'] = 'capacity';
        exprValues[':trueVal'] = true;
        exprValues[':minCap'] = currentSite.occupied + currentSite.reserved + n;
      }

      transactItems.push({
        Update: {
          TableName: this.tableName,
          Key: { PK: this.pk('SITE', result.nextSite.id), SK: 'META' },
          UpdateExpression:
            'SET #version = :nextVersion, occupied = :nextOccupied, reserved = :nextReserved, accepting = :nextAccepting',
          ConditionExpression: condParts.join(' AND '),
          ExpressionAttributeNames: exprNames,
          ExpressionAttributeValues: exprValues,
        },
      });
    } else if (currentSite && params.siteIdOverride) {
      transactItems.push({
        ConditionCheck: {
          TableName: this.tableName,
          Key: { PK: this.pk('SITE', currentSite.id), SK: 'META' },
          ConditionExpression: 'attribute_exists(PK)',
        },
      });
    }

    try {
      await this.runTransact({ TransactItems: transactItems });
      return { receipt, replayed: false };
    } catch (err) {
      if (err instanceof TransactionCanceledException) {
        const replay = await this.getIdemp(
          params.userId,
          params.idempotencyKey,
          params.requestDigest,
          params.nowIso
        );
        if (replay) return { receipt: replay, replayed: true };
        throw new DomainError(
          'STALE_VERSION',
          'Another team updated this case or shelter. State has been refreshed.',
          409
        );
      }
      throw err;
    }
  }

  async refreshSiteWithIdempotency(params: RefreshSiteParams): Promise<MutationResult> {
    const existing = await this.getIdemp(
      params.userId,
      params.idempotencyKey,
      params.requestDigest,
      params.nowIso
    );
    if (existing) return { receipt: existing, replayed: true };

    const currentSite = await this.getSite(params.siteId);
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

    const receipt: Receipt = {
      id: nextSite.id,
      version: nextSite.version,
      at: params.nowIso,
    };
    const ttl = Math.floor(Date.parse(params.nowIso) / 1000) + 24 * 60 * 60;

    try {
      await this.runTransact({
        TransactItems: [
          {
            Update: {
              TableName: this.tableName,
              Key: { PK: this.pk('SITE', nextSite.id), SK: 'META' },
              UpdateExpression:
                'SET #version = :nextVersion, occupied = :occupied, accepting = :accepting, reportedAt = :reportedAt',
              ConditionExpression:
                'attribute_exists(PK) AND #version = :expectedVersion AND reserved = :expectedReserved',
              ExpressionAttributeNames: { '#version': 'version' },
              ExpressionAttributeValues: {
                ':expectedVersion': params.expectedSiteVersion,
                ':expectedReserved': currentSite.reserved,
                ':nextVersion': nextSite.version,
                ':occupied': nextSite.occupied,
                ':accepting': nextSite.accepting,
                ':reportedAt': nextSite.reportedAt,
              },
            },
          },
          {
            Put: {
              TableName: this.tableName,
              Item: {
                PK: this.pk('USER', params.userId),
                SK: `IDEMP#${params.idempotencyKey}`,
                requestDigest: params.requestDigest,
                receipt,
                ttl,
              },
              ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
            },
          },
        ],
      });
      return { receipt, replayed: false };
    } catch (err) {
      if (err instanceof TransactionCanceledException) {
        const replay = await this.getIdemp(
          params.userId,
          params.idempotencyKey,
          params.requestDigest,
          params.nowIso
        );
        if (replay) return { receipt: replay, replayed: true };
        throw new DomainError('STALE_VERSION', 'Shelter version conflict', 409);
      }
      throw err;
    }
  }

  async listDueHolds(nowIso: string): Promise<StoredCase[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk AND GSI2SK <= :due',
        ExpressionAttributeValues: {
          ':pk': `${this.tenantPrefix}HELD`,
          ':due': `${nowIso}#\uffff`,
        },
        Limit: PAGE_LIMIT,
      })
    );
    return (res.Items ?? []).map((item) => this.toStoredCase(item));
  }

  async expireHoldSystem(caseId: string, nowIso: string, correlationId: string): Promise<boolean> {
    const currentCase = await this.getCase(caseId);
    if (!currentCase || currentCase.status !== 'HELD' || !currentCase.shelterId || !currentCase.holdId) {
      return false;
    }
    const site = await this.getSite(currentCase.shelterId);
    if (!site) return false;

    let result;
    try {
      result = expireHold(currentCase, site, nowIso);
    } catch {
      return false;
    }

    const updatedCase: StoredCase = {
      ...result.nextCase,
      ownerId: currentCase.ownerId,
      previousShelterId: result.previousShelterId ?? currentCase.previousShelterId,
    };

    try {
      await this.runTransact({
        TransactItems: [
          {
            Put: {
              TableName: this.tableName,
              Item: {
                PK: this.pk('CASE', updatedCase.id),
                SK: 'META',
                GSI1PK: `${this.tenantPrefix}CASE`,
                GSI1SK: `${updatedCase.updatedAt}#${updatedCase.id}`,
                ...updatedCase,
              },
              ConditionExpression:
                'attribute_exists(PK) AND #version = :expectedVersion AND #status = :held AND holdId = :holdId',
              ExpressionAttributeNames: { '#version': 'version', '#status': 'status' },
              ExpressionAttributeValues: {
                ':expectedVersion': currentCase.version,
                ':held': 'HELD',
                ':holdId': currentCase.holdId,
              },
            },
          },
          {
            Update: {
              TableName: this.tableName,
              Key: { PK: this.pk('SITE', site.id), SK: 'META' },
              UpdateExpression: 'SET #version = :nextVersion, reserved = :nextReserved',
              ConditionExpression:
                'attribute_exists(PK) AND #version = :expectedSiteVersion AND reserved = :expectedReserved',
              ExpressionAttributeNames: { '#version': 'version' },
              ExpressionAttributeValues: {
                ':expectedSiteVersion': site.version,
                ':expectedReserved': site.reserved,
                ':nextVersion': result.nextSite!.version,
                ':nextReserved': result.nextSite!.reserved,
              },
            },
          },
          {
            Put: {
              TableName: this.tableName,
              Item: {
                PK: this.pk('CASE', updatedCase.id),
                SK: `EVENT#${padVersion(updatedCase.version)}`,
                ...result.event,
                version: updatedCase.version,
                actorRef: 'SYSTEM',
                correlationId,
                previousShelterId: result.previousShelterId,
              },
              ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
            },
          },
        ],
      });
      return true;
    } catch (err) {
      if (err instanceof TransactionCanceledException) {
        return false;
      }
      throw err;
    }
  }

  async seedDemoData(sites: Site[], reset: boolean): Promise<{ seeded: boolean; count: number }> {
    const existing = await this.listSites();
    if (existing.items.length > 0 && !reset) {
      return { seeded: false, count: existing.items.length };
    }
    if (reset) {
      const existingCases = await this.listCasesScoped({});
      for (const c of existingCases.items) {
        await this.doc.send(
          new DeleteCommand({
            TableName: this.tableName,
            Key: { PK: this.pk('CASE', c.id), SK: 'META' },
          })
        );
        const evs = await this.listCaseEvents(c.id);
        for (const ev of evs.items) {
          await this.doc.send(
            new DeleteCommand({
              TableName: this.tableName,
              Key: { PK: this.pk('CASE', c.id), SK: `EVENT#${padVersion(ev.version)}` },
            })
          );
        }
      }
      for (const s of existing.items) {
        await this.doc.send(
          new DeleteCommand({
            TableName: this.tableName,
            Key: { PK: this.pk('SITE', s.id), SK: 'META' },
          })
        );
      }
    }
    for (const s of sites) {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: this.pk('SITE', s.id),
            SK: 'META',
            GSI1PK: `${this.tenantPrefix}SITE`,
            GSI1SK: `${padDistance(s.distanceM)}#${s.id}`,
            ...s,
          },
        })
      );
    }
    return { seeded: true, count: sites.length };
  }

  async close(): Promise<void> {
    this.client.destroy();
  }
}
