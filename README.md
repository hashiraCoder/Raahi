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
1. **Volunteer** records an anonymized group (`adults`, `children`, `stepFree`, coarse `zone`) only after explicit consent—with optional English/Hindi/Hinglish note prefill (`AI_PROVIDER=groq` with `openai/gpt-oss-120b`, `AI_PROVIDER=bedrock` future option, or `AI_PROVIDER=manual`).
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
  Api -.->|"AI_PROVIDER=groq (default demo)"| Strands["AWS Strands Agents SDK (@strands-agents/sdk)"]
  Strands -.->|"OpenAIModel (https://api.groq.com/openai/v1)"| Groq["Groq Inference (openai/gpt-oss-120b)"]
  Api -.->|"AI_PROVIDER=bedrock (optional future)"| Bedrock["Amazon Bedrock ConverseCommand"]
```

### Exact AWS & AI Integration
- **Amazon DynamoDB** (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`):
  - `CreateTableCommand` / `DescribeTableCommand` ([migrate.ts](apps/api/src/scripts/migrate.ts)) for single-table setup (`PK`, `SK`, `GSI1` for case/site lists, `GSI2` for held-expiry sweeps, `PAY_PER_REQUEST`, TTL enabled).
  - `TransactWriteCommand` ([dynamodb.ts](apps/api/src/storage/dynamodb.ts)) with `ConditionExpression` checks (`#version`, `#status`, `occupied`, `reserved`, `accepting`, `#capacity >= :minCap`) to prevent oversubscription across concurrent API instances, plus atomic event-log and `Idempotency-Key` receipt writes.
  - `GetCommand` (`ConsistentRead: true`), `PutCommand`, `QueryCommand`, `DeleteCommand`.
  - Reviewable IaC template in [infra/template.yaml](infra/template.yaml) (not provisioned automatically). Local runs use `amazon/dynamodb-local:2.5.3` (`DYNAMODB_ENDPOINT=http://127.0.0.1:8000`) or `STORAGE_ADAPTER=memory`.
- **AWS Strands Agents + Groq Inference** (`@strands-agents/sdk`, `openai`):
  - **Agent Orchestration (`AI_PROVIDER=groq`, configured demo provider):** Uses `Agent`, `tool`, and `OpenAIModel` (`api: 'chat'`) from `@strands-agents/sdk` pointed at Groq's OpenAI-compatible endpoint (`https://api.groq.com/openai/v1`, model `openai/gpt-oss-120b`, fallback model `openai/gpt-oss-20b`).
  - **5 Bounded Read-Only Tools:** `getCaseRequirements`, `getShelterCandidates`, `checkReportFreshness`, `explainCandidate`, and `findEligibleAlternatives` — all backed by deterministic `@raahi/domain` functions (`rankCandidates`, `isSiteFresh`, `available`, `groupSize`). The agent never mutates state or reserves beds.
  - **Multilingual Intake Extraction:** Strict JSON-schema structured outputs (`ExtractionSchema`) supporting English, Hindi, and Hinglish with PII redaction (`redactPii`) and server-side Zod validation.
  - **Free-Tier Quota Management:** Max 1 in-flight AI request per case/site revision, revision-keyed response caching, user-triggered rechecks only (zero AI calls on polling or keystrokes), configurable timeout (`AI_TIMEOUT_MS`), and graceful HTTP 429 / missing-key manual fallback.
- **Amazon Bedrock** (`@aws-sdk/client-bedrock-runtime`):
  - Preserved as an optional future provider (`AI_PROVIDER=bedrock`, `ConverseCommand` in [service.ts](apps/api/src/ai/service.ts)) while AWS account Bedrock verification is pending.
- **Manual Mode (`AI_PROVIDER=manual`):** The complete coordination workflow operates deterministically without any model dependency or AI credentials.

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
├── Raahi_SDLC/              # Versioned SDLC specs, OpenAPI contract, reference oracle & PROGRESS.md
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
- **HTTPS / Secure Context for Voice Intake on EC2:**
  - Browsers require `https://` or `http://localhost` (`window.isSecureContext === true`) for microphone access and Web Speech API. Plain `http://<ec2-ip>:3001` will be blocked by Chrome.
  - **Immediate demo via SSH tunnel (no domain required):**
    ```bash
    ssh -N -L 3001:127.0.0.1:3001 <ec2-user>@<ec2-ip>
    ```
    Then open `http://localhost:3001/report` in Chrome.
  - **Domain + Trusted TLS on EC2:** Point a domain to the EC2 instance and run Caddy with [infra/Caddyfile](infra/Caddyfile) (`RAAHI_DOMAIN=your-domain.example.com caddy run --config infra/Caddyfile`). Express is configured with `app.set('trust proxy', 1)` so `Secure` cookies and same-origin checks work behind TLS-terminating proxies.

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
| Unit, Contract & API Suite | `npm test` | **29/29 passed** (12 domain, 4 contract schemas, 13 API/AI/Strands tests including 100-contender race: **1 hold + 99 conflicts**) |
| DynamoDB Local Integration | `npm run test:integration` | Previously passed against `amazon/dynamodb-local:2.5.3` (20 parallel accepts → 1 hold + 19 conflicts); requires Docker Desktop running |
| Playwright E2E Workflow | `npm run test:e2e` | **1/1 passed** (`4` isolated browser contexts across `360×800`, `390×844`, `768×1024`, `1366×768`, `1440×900`, full intake → revoke D → rematch E → depart → admit) |

> **AWS Service Boundary Note:** The application uses AWS SDK v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-bedrock-runtime`) and AWS Strands Agents (`@strands-agents/sdk`). Local verification uses `amazon/dynamodb-local:2.5.3` (when Docker Desktop is running) or `STORAGE_ADAPTER=memory` for offline UI/E2E testing, and `AI_PROVIDER=groq` (falling back gracefully to manual mode when `GROQ_API_KEY` is unset). `infra/template.yaml` provides a reviewable CloudFormation/SAM table definition; no paid cloud resources are provisioned.

---

## Rehearsal Runbook (Windows PowerShell)

### Option A: With DynamoDB Local (Docker Desktop running)
```powershell
npm run db:up
npm run build
npm run db:migrate
npm run db:reset
npm start
```

### Option B: Standalone Memory Mode (No Docker required)
```powershell
$env:STORAGE_ADAPTER="memory"; $env:AI_MODE="off"; npm run build; npm start
```

### Four-Session Browser Setup (Pre-login before recording)
Open 4 separate browser profiles / incognito windows at `http://127.0.0.1:3001`:
1. **Volunteer** (`volunteer`) → `/report`
2. **Coordinator** (`coordinator`) → `/desk`
3. **Operator D** (`operator_d`) → `/operator` (`D · Dawn`, starts `7 occupied / 10 capacity`, `3 free`)
4. **Operator E** (`operator_e`) → `/operator` (`E · Elm`, starts `6 occupied / 16 capacity`, `10 free`)

---

## 2:50 Demo Narration & Shot List
- **0:00–0:15 (Hook):** Show Coordinator Desk + SVG distance diagram. *"The nearest shelter is 300 metres away. It cannot take children. Where can this family of three stay together tonight?"*
- **0:15–0:35 (Volunteer Intake, Mobile 360px):** Switch to Volunteer window. Click **Use example** (`Kashmere Gate par ek maa aur do bachche hain`), verify `1 adult · 2 children`, `Keep all 3 together`, check explicit consent, click **Send to coordinator**.
- **0:35–1:00 (Five-Way Comparison):** Switch to Coordinator Desk → open case. Show `A · Arcade` (Adults only, stale counts hidden), `B · Birch` (Only 2 free), `C · Courtyard` (Report outdated · verify first), `D · Dawn` (Recommended, 3 of 10 free), `E · Elm` (Backup, 10 of 16 free). Click **Request 3 spaces** on **D · Dawn**.
- **1:00–1:22 (Dawn Acceptance):** Switch to Operator D. Check **Current headcount checked: 3 free spaces available**, click **Confirm 3 spaces for 15 min**. Show segmented bar: `Occupied: 7 · Reserved: 3 · Free: 0`.
- **1:22–1:50 (Withdrawal & Recovery):** On Operator D, select `Facility issue (releases 3 & pauses intake)` and click **Withdraw confirmation**. Show `× Intake paused` and `Reserved: 0 · Free: 3`. Switch to Coordinator: show amber banner (*D · Dawn withdrew its confirmation. All 3 spaces were released*) and **E · Elm** automatically promoted as recommended match. Click **Request 3 spaces** on **E · Elm**.
- **1:50–2:18 (Elm Confirmation, Departure & Arrival):** Switch to Operator E → check headcount → **Confirm 3 spaces for 15 min**. Switch to Coordinator → check consent & destination → **Record departure** (`In transit to E · Elm`). Switch to Operator E → click **Confirm arrival (3)** → `Occupied: 9 · Reserved: 0 · Free: 7`.
- **2:18–2:43 (AWS Evidence & Concurrency Proof):** Show terminal running `npm test` (highlighting the **100-contender race**: `1 hold + 99 conflicts`) and `dynamodb.ts` `TransactWriteCommand` conditional write.
- **2:43–2:50 (Final Receipt & Scope):** Switch to Coordinator receipt (`Arrival confirmed at E · Elm · 3 people admitted`) and factual timeline, noting the persistent **Training demo · Simulated cases · No emergency response** strip.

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
