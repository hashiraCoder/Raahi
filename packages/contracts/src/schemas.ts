import { z } from 'zod';

export const ZoneSchema = z.enum([
  'KASHMERE_GATE',
  'ANAND_VIHAR',
  'NEW_DELHI_STATION',
  'SARAI_KALE_KHAN',
  'DWARKA',
  'ROHINI',
  'CONNAUGHT_PLACE',
]);
export type Zone = z.infer<typeof ZoneSchema>;

export interface ZoneMeta {
  id: Zone;
  label: string;
  hindiLabel: string;
  aliases: string[];
}

export const SUPPORTED_ZONES: readonly ZoneMeta[] = [
  {
    id: 'KASHMERE_GATE',
    label: 'Kashmere Gate',
    hindiLabel: 'कश्मीरी गेट',
    aliases: ['kashmere gate', 'kashmiri gate', 'isbt kashmere gate', 'कश्मीरी गेट'],
  },
  {
    id: 'ANAND_VIHAR',
    label: 'Anand Vihar',
    hindiLabel: 'आनंद विहार',
    aliases: ['anand vihar', 'isbt anand vihar', 'आनंद विहार'],
  },
  {
    id: 'NEW_DELHI_STATION',
    label: 'New Delhi Railway Station',
    hindiLabel: 'नई दिल्ली रेलवे स्टेशन',
    aliases: ['new delhi railway station', 'new delhi station', 'ndls', 'paharganj', 'नई दिल्ली'],
  },
  {
    id: 'SARAI_KALE_KHAN',
    label: 'Sarai Kale Khan',
    hindiLabel: 'सराय काले खान',
    aliases: ['sarai kale khan', 'nizamuddin', 'सराय काले खान'],
  },
  {
    id: 'DWARKA',
    label: 'Dwarka',
    hindiLabel: 'द्वारका',
    aliases: ['dwarka', 'द्वारका'],
  },
  {
    id: 'ROHINI',
    label: 'Rohini',
    hindiLabel: 'रोहिणी',
    aliases: ['rohini', 'रोहिणी'],
  },
  {
    id: 'CONNAUGHT_PLACE',
    label: 'Connaught Place',
    hindiLabel: 'कनॉट प्लेस',
    aliases: ['connaught place', 'cp', 'rajiv chowk', 'कनॉट प्लेस'],
  },
] as const;

export const RoleSchema = z.enum(['VOLUNTEER', 'COORDINATOR', 'OPERATOR', 'SYSTEM']);
export type Role = z.infer<typeof RoleSchema>;

export const CaseStatusSchema = z.enum([
  'OPEN',
  'PENDING',
  'HELD',
  'EN_ROUTE',
  'REVIEW',
  'ADMITTED',
  'CANCELLED',
]);
export type CaseStatus = z.infer<typeof CaseStatusSchema>;

export const CandidateReasonSchema = z.enum([
  'PAUSED',
  'FAMILY_REQUIRED',
  'ACCESS_REQUIRED',
  'UNVERIFIED',
  'REQUESTABLE',
  'NO_SPACE',
]);
export type CandidateReason = z.infer<typeof CandidateReasonSchema>;

export const WithdrawReasonCodeSchema = z.enum(['TIMEOUT', 'CHANGE']);
export type WithdrawReasonCode = z.infer<typeof WithdrawReasonCodeSchema>;

export const DeclineReasonCodeSchema = z.enum(['FULL', 'INCOMPATIBLE', 'PAUSED']);
export type DeclineReasonCode = z.infer<typeof DeclineReasonCodeSchema>;

export const RevokeReasonCodeSchema = z.enum(['FACILITY_ISSUE', 'CAPACITY_LOSS']);
export type RevokeReasonCode = z.infer<typeof RevokeReasonCodeSchema>;

export const CancelReasonCodeSchema = z.enum([
  'CONSENT_WITHDRAWN',
  'OTHER_SUPPORT',
  'DECLINED',
]);
export type CancelReasonCode = z.infer<typeof CancelReasonCodeSchema>;

const idString = z.string().min(1).max(128);
const versionInt = z.number().int().min(1).max(2147483647);
const isoDateTime = z.string().datetime({ offset: true });

export const ExtractionSchema = z
  .object({
    zone: ZoneSchema.nullable(),
    adults: z.number().int().min(0).max(20).nullable(),
    children: z.number().int().min(0).max(20).nullable(),
    stepFree: z.boolean().nullable(),
    review: z.boolean(),
    questions: z.array(z.string().min(1).max(128)).max(4),
    unsupportedLocation: z.string().min(1).max(128).nullable().optional(),
  })
  .strict();
export type Extraction = z.infer<typeof ExtractionSchema>;

export const IntakeSchema = z
  .object({
    zone: ZoneSchema,
    adults: z.number().int().min(1).max(20),
    children: z.number().int().min(0).max(19),
    stepFree: z.boolean(),
    consent: z.literal(true),
  })
  .strict()
  .refine((val) => val.adults + val.children <= 20, {
    message: 'Total group size (adults + children) must not exceed 20',
  });
export type Intake = z.infer<typeof IntakeSchema>;

export const CaseSchema = z
  .object({
    zone: ZoneSchema,
    adults: z.number().int().min(1).max(20),
    children: z.number().int().min(0).max(19),
    stepFree: z.boolean(),
    id: idString,
    version: versionInt,
    status: CaseStatusSchema,
    consentAt: isoDateTime,
    updatedAt: isoDateTime,
    shelterId: idString.optional(),
    holdId: idString.optional(),
    expiresAt: isoDateTime.optional(),
    followUpAt: isoDateTime.optional(),
    requestedAt: isoDateTime.optional(),
  })
  .strict();
export type Case = z.infer<typeof CaseSchema>;

export const SiteSchema = z
  .object({
    id: idString,
    label: z.string().min(1).max(128),
    zone: ZoneSchema.optional(),
    family: z.boolean(),
    stepFree: z.boolean(),
    accepting: z.boolean(),
    capacity: z.number().int().min(0).max(100000),
    occupied: z.number().int().min(0).max(100000),
    reserved: z.number().int().min(0).max(100000),
    reportedAt: isoDateTime.nullable(),
    distanceM: z.number().int().min(0).max(100000),
    version: versionInt,
  })
  .strict();
export type Site = z.infer<typeof SiteSchema>;

export const ErrorSchema = z
  .object({
    code: z.string().min(1).max(128),
    message: z.string().min(1).max(128),
    requestId: z.string().min(1).max(128),
  })
  .strict();
export type ApiErrorBody = z.infer<typeof ErrorSchema>;

export const ReceiptSchema = z
  .object({
    id: idString,
    version: versionInt,
    at: isoDateTime,
  })
  .strict();
export type Receipt = z.infer<typeof ReceiptSchema>;

export const SessionSchema = z
  .object({
    role: RoleSchema,
    csrfToken: z.string().min(1).max(128),
    siteId: idString.optional(),
  })
  .strict();
export type Session = z.infer<typeof SessionSchema>;

export const EventSchema = z
  .object({
    role: RoleSchema,
    action: z.string().min(1).max(128),
    at: isoDateTime,
    reasonCode: z.string().min(1).max(128).optional(),
    from: CaseStatusSchema.nullable(),
    to: CaseStatusSchema,
    shelterId: idString.optional(),
  })
  .strict();
export type CaseEvent = z.infer<typeof EventSchema>;

export const CandidateSchema = z
  .object({
    site: SiteSchema,
    reason: CandidateReasonSchema,
  })
  .strict();
export type Candidate = z.infer<typeof CandidateSchema>;

export const LoginBodySchema = z
  .object({
    username: z.string().min(1).max(128),
    password: z.string().min(1).max(128),
  })
  .strict();
export type LoginBody = z.infer<typeof LoginBodySchema>;

export const ExtractBodySchema = z
  .object({
    text: z.string().min(1).max(600),
  })
  .strict();
export type ExtractBody = z.infer<typeof ExtractBodySchema>;

export const SuggestBodySchema = z
  .object({
    caseVersion: versionInt,
  })
  .strict();
export type SuggestBody = z.infer<typeof SuggestBodySchema>;

export const AiProviderSchema = z.enum(['groq', 'bedrock', 'manual']);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const ToolCallTraceSchema = z
  .object({
    toolName: z.string().min(1).max(64),
    durationMs: z.number().int().min(0),
    summary: z.string().min(1).max(256),
  })
  .strict();
export type ToolCallTrace = z.infer<typeof ToolCallTraceSchema>;

export const CandidateExclusionSchema = z
  .object({
    siteId: idString,
    label: z.string().min(1).max(128),
    reason: CandidateReasonSchema,
  })
  .strict();
export type CandidateExclusion = z.infer<typeof CandidateExclusionSchema>;

export const SuggestResponseSchema = z
  .object({
    siteId: idString.nullable(),
    caseVersion: versionInt,
    reasons: z.array(z.string().min(1).max(128)),
    provider: AiProviderSchema.optional(),
    modelId: z.string().min(1).max(128).nullable().optional(),
    orchestrator: z.enum(['strands-agents', 'bedrock-converse', 'deterministic']).optional(),
    toolCalls: z.array(ToolCallTraceSchema).optional(),
    latencyMs: z.number().int().min(0).optional(),
    evaluatedAt: isoDateTime.optional(),
    candidatesEvaluated: z.number().int().min(0).optional(),
    exclusions: z.array(CandidateExclusionSchema).optional(),
    explanation: z.string().min(1).max(600).optional(),
    fallback: z.boolean().optional(),
    fallbackReason: z.string().min(1).max(128).nullable().optional(),
    cached: z.boolean().optional(),
  })
  .strict();
export type SuggestResponse = z.infer<typeof SuggestResponseSchema>;

export const RefreshSiteBodySchema = z
  .object({
    siteVersion: versionInt,
    occupied: z.number().int().min(0).max(100000),
    accepting: z.boolean(),
    checked: z.literal(true),
  })
  .strict();
export type RefreshSiteBody = z.infer<typeof RefreshSiteBodySchema>;

export const RequestCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    siteId: idString,
  })
  .strict();
export type RequestCaseBody = z.infer<typeof RequestCaseBodySchema>;

export const WithdrawCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    reasonCode: WithdrawReasonCodeSchema,
  })
  .strict();
export type WithdrawCaseBody = z.infer<typeof WithdrawCaseBodySchema>;

export const DeclineCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    reasonCode: DeclineReasonCodeSchema,
  })
  .strict();
export type DeclineCaseBody = z.infer<typeof DeclineCaseBodySchema>;

export const AcceptCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    siteVersion: versionInt,
    checked: z.literal(true),
  })
  .strict();
export type AcceptCaseBody = z.infer<typeof AcceptCaseBodySchema>;

export const DepartCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    holdId: idString,
    consentRechecked: z.literal(true),
    destinationConfirmed: z.literal(true),
  })
  .strict();
export type DepartCaseBody = z.infer<typeof DepartCaseBodySchema>;

export const RevokeCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    holdId: idString,
    reasonCode: RevokeReasonCodeSchema,
  })
  .strict();
export type RevokeCaseBody = z.infer<typeof RevokeCaseBodySchema>;

export const AcknowledgeCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    contactConfirmed: z.literal(true),
    nextStepAgreed: z.literal(true),
  })
  .strict();
export type AcknowledgeCaseBody = z.infer<typeof AcknowledgeCaseBodySchema>;

export const AdmitCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    holdId: idString,
    arrivalConfirmed: z.literal(true),
  })
  .strict();
export type AdmitCaseBody = z.infer<typeof AdmitCaseBodySchema>;

export const CancelCaseBodySchema = z
  .object({
    caseVersion: versionInt,
    reasonCode: CancelReasonCodeSchema,
    followUpConfirmed: z.boolean(),
  })
  .strict();
export type CancelCaseBody = z.infer<typeof CancelCaseBodySchema>;
