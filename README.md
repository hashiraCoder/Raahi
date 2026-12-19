# Raahi · Winter Shelter Coordination

**One-liner:** Raahi helps a winter outreach coordinator answer *"Which shelter has confirmed room for this entire group, and did they arrive?"* without splitting families or relying on stale occupancy counts.

> **Training Demo Notice:** All cases, shelters (`A–E`), headcounts, and user accounts in this repository are **synthetic demonstration fixtures**. Raahi has **no government control-room integration**, **no live DUSIB feed**, and **no emergency dispatch capability**.

- **Event:** AWS Winter Hacks 2026
- **Demo Video (3 min):** `[Add unlisted/public YouTube link before submission]`
- **Implementation Date:** 19 December 2026
- **Owner:** Shivam Kumar

---

## The Winter Outreach Problem
Public shelter summaries (such as the [DUSIB Delhi shelter occupancy report](https://www.delhishelterboard.in/occupancy-report/), which on 19 Dec 2026 at 11:07 IST listed 383 locations with 201 reporting) publish aggregate nightly counts—not confirmed reservations for a specific group. A published headcount alone cannot guarantee that a shelter is currently accepting families, has step-free access, or can hold space long enough for an outreach team to travel there.

Raahi models the **human-confirmed coordination loop** from volunteer intake to operator-verified arrival:
1. **Volunteer** records an anonymized group (`adults`, `children`, `stepFree`, coarse `zone`) only after explicit consent—with optional Hindi/Hinglish note prefill (`AI_MODE=bedrock` or `Manual mode`).
2. **Coordinator** reviews deterministic candidate rankings (`REQUESTABLE` → `UNVERIFIED` → `EXCLUDED` with explicit reasons) and requests one shelter.
3. **Shelter Operator** verifies physical headcount and creates a time-bounded **15-minute hold** (`TransactWriteCommand` atomic reservation).
4. **Failure & Replanning:** If the shelter revokes capacity before departure, the case reopens, the affected shelter is paused for review, and the coordinator rematches to an alternative shelter (**E · Elm**). If revoked en route, the case enters `REVIEW` and blocks rematching until human contact is confirmed.
5. **Confirmed Handover:** Coordinator confirms renewed consent and departure (`EN_ROUTE`); only the receiving operator can confirm arrival (`ADMITTED`), converting `reserved` spaces into `occupied`.

---

## Architecture & AWS Integration

```mermaid
flowchart LR
  Web["React + Vite SPA (apps/web)"] -->|Same-origin JSON + Cookie + CSRF + Idempotency-Key| Api["Express API (apps/api)"]
  Api --> Domain["Pure Domain Engine (packages/domain)"]
  Api -->|AWS SDK v3 TransactWriteCommand / Query / Get / Put| Ddb["Amazon DynamoDB / DynamoDB Local"]
  Worker["60s Expiry Sweep Worker"] --> Ddb
  Api -.->|"Optional read-only (AI_MODE=bedrock)"| Bedrock["Amazon Bedrock ConverseCommand"]
```

### Exact AWS SDK v3 Operations
- **Amazon DynamoDB** (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`):
  - `CreateTableCommand` / `DescribeTableCommand` ([migrate.ts](apps/api/src/scripts/migrate.ts)) for single-table setup (`PK`, `SK`, `GSI1` for case/site lists, `GSI2` for held-expiry sweeps, `PAY_PER_REQUEST`, TTL enabled).
  - `TransactWriteCommand` ([dynamodb.ts](apps/api/src/storage/dynamodb.ts)) with `ConditionExpression` checks (`#version`, `#status`, `occupied`, `reserved`, `accepting`, `#capacity >= :minCap`) to prevent oversubscription across concurrent API instances, plus atomic event-log and `Idempotency-Key` receipt writes.
  - `GetCommand` (`ConsistentRead: true`), `PutCommand`, `QueryCommand`, `DeleteCommand`.
  - Reviewable IaC template in [infra/template.yaml](infra/template.yaml) (not provisioned automatically).
- **Amazon Bedrock** (`@aws-sdk/client-bedrock-runtime`):
  - Optional `ConverseCommand` ([service.ts](apps/api/src/ai/service.ts)) for Hindi/Hinglish intake extraction (`extraction.schema.json`) and a read-only, 3-tool-call-budget coordinator assistant.
  - **Manual mode (`AI_MODE=off`, default):** The complete coordination workflow operates deterministically without any model dependency.

---

## Repository Layout
```text
.
├── apps/
│   ├── api/                 # Express TypeScript API, auth, DynamoDB & memory repos, expiry worker, Bedrock adapter
│   └── web/                 # React + Vite + TypeScript responsive SPA
├── packages/
│   ├── contracts/           # Strict Zod schemas matching OpenAPI 3.1 & extraction.schema.json
│   └── domain/              # Pure state transitions, stock conservation, deterministic candidate ranking
├── infra/
│   ├── docker-compose.yml   # Local DynamoDB (amazon/dynamodb-local:2.5.3 on 127.0.0.1:8000)
│   └── template.yaml        # Reviewable CloudFormation/SAM DynamoDB table definition
├── tests/
│   ├── integration/         # Multi-instance DynamoDB Local concurrency & idempotency tests
│   └── e2e/                 # Playwright multi-browser end-to-end rescue workflow test
├── Raahi_Antigravity_SDLC/  # Versioned SDLC specs, OpenAPI contract, reference oracle & PROGRESS.md
├── .env.example             # Environment configuration template (no secrets)
└── playwright.config.ts     # Playwright test runner config
```

---

## Quick Start (Local Demo)

### Prerequisites
- **Node.js** `>= 22.0.0` (verified on `v24.15.0`)
- **Docker Desktop** (for DynamoDB Local `amazon/dynamodb-local:2.5.3`)

### 1. Install & Configure
```bash
npm ci
cp .env.example .env.local
```
> Edit `.env.local` to set your own `SESSION_SECRET` and synthetic demo passwords if desired. Never commit `.env.local`.

### 2. Start DynamoDB Local, Build, Migrate & Seed
```bash
npm run db:up
npm run build
npm run db:migrate
npm run db:seed
```
`db:seed` shifts the timestamps in `contracts/demo.json` relative to your current clock so `D · Dawn` starts with **3 available spaces** and `C · Courtyard` is marked **UNVERIFIED** (stale report). Use `npm run db:reset` to wipe and re-seed between demo runs.

### 3. Run the Application
- **Production-style local server** (Express serves API + built SPA on `http://127.0.0.1:3001`):
  ```bash
  npm start
  ```
- **Development mode** (Vite on `http://localhost:5173` + API on `http://127.0.0.1:3001`):
  ```bash
  npm run dev
  ```

### Synthetic Demo Accounts
Usernames (passwords configured in `.env.local` / `.env.example`):
| Role | Username | Scope |
|---|---|---|
| Volunteer | `volunteer` | Record consented intake (`/report`), view own cases (`/my-cases`) |
| Coordinator | `coordinator` | Triage queue (`/desk`), rank candidates, request/depart/acknowledge (`/cases/:id`) |
| Operator (D) | `operator_d` | Manage `D · Dawn` (`/operator`): headcount, accept/decline, revoke, admit |
| Operator (E) | `operator_e` | Manage `E · Elm` (`/operator`): headcount, accept/decline, revoke, admit |

---

## Automated Tests & Observed Results
All checks below were executed on **19 December 2026** against the implemented codebase:

| Check | Command | Observed Result |
|---|---|---|
| Reference Domain Oracle | `cd Raahi_Antigravity_SDLC/Raahi && node --test reference/domain.test.mjs` | **12/12 passed** |
| Typecheck & Lint | `npm run typecheck && npm run lint` | **0 errors** across all workspaces |
| Production Build | `npm run build` | **Succeeded** (`contracts`, `domain`, `api`, `web`) |
| Unit, Contract & API Suite | `npm test` | **20/20 passed** (10 domain, 4 contract schemas, 6 API/AI tests) |
| DynamoDB Local Integration | `npm run test:integration` | **1/1 passed** (2 API instances, 20 parallel accepts → **1 hold + 19 conflicts**, idempotency replay & `KEY_REUSED`, revoke D → rematch E → admit) |
| Playwright E2E Workflow | `npm run test:e2e` | **1/1 passed** (`10.3s`, 4 isolated browser contexts including `360×800` mobile overflow check, full intake → revoke → rematch → depart → admit) |

---

## Operational Limits & Pilot Readiness
This hackathon release is a **local engineering prototype** using synthetic data. Before any real-world pilot, the following gates ([07_RELEASE.md](Raahi_Antigravity_SDLC/Raahi/docs/07_RELEASE.md)) must be completed with shelter partners:
- Replace synthetic demo logins with partner-managed SSO and MFA.
- Agree on hold durations, walk-in reconciliation, checkout workflows, and staffed operating hours.
- Complete safeguarding, privacy/retention review, durable alerting, and backup/restore testing.

---

## Sources, Credits & AI Tooling Disclosure
- **Public Context:** [DUSIB Occupancy Report](https://www.delhishelterboard.in/occupancy-report/), [DUSIB Winter Action Plan 2026–27](https://delhishelterboard.in/main/wp-content/uploads/2026/11/D-636-Winter-Action-Plan-2026-27.pdf), and [DUSIB Shelter Resources](https://delhishelterboard.in/main/?page_id=3346).
- **Dependencies:** Node.js, TypeScript, React, Vite, React Router, Express, Zod, `scrypt-js`, AWS SDK v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-bedrock-runtime`), Playwright, Docker (`amazon/dynamodb-local:2.5.3`).
- **AI Coding Tools:** Antigravity was used to implement the monorepo, DynamoDB transactional adapter, React UI, and automated test suites from the workspace SDLC specifications.

---

## Pre-Publish Checklist (Before Making Repo Public)
- [ ] Confirm `.env.local` is **not** tracked (`git status` / `git ls-files`).
- [ ] Run a secret scan across git history before pushing to a public repository.
- [ ] Record the ≤3-minute demo video and paste the YouTube link at the top of this `README.md`.
- [ ] Verify the public repository and video link work when signed out before submitting.
