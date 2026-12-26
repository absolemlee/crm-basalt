# Universal Operations Core (UOC)
## Phase 1 — isolated development baseline
Date: 2026-12-26. Owner decision: adopt BasaltCRM as modifiable foundational code; retain MIT notices. Baseline: absolemlee/crm-basalt main, commit 6864cfeeb1949b2000a675b0563abba32c75dcf7, package version 1.3.2. No change to main or live Mameyal.
Mission: communicative and economic autonomy through accessible, agent-operated community and enterprise infrastructure.
### Approved sequence
1. Isolated development environment.
2. Validate installation, dependencies and schema.
3. Harden authentication, tenant isolation and permissions.
4. Shared agent identity and capability registry.
5. Connect Mameyal reception to CRM.
6. Unified interaction and conversation records.
7. Audit VoIP.ms capabilities.
8. Controlled telecommunications provisioning.
9. Subscription-driven activation.
10. Community publishing and federation.
### Decisions and controls
- Development branch only; no production data, credentials, external API calls or public deployment.
- Local Docker Compose, Node 24 (matches upstream CI), MongoDB 7 replica set (Prisma transaction support); versions provisional until Phase 2. Internal network, loopback app binding, synthetic data only.
- Existing Cypress push workflow uses repository secrets and mutates databases; replaced on this branch with inert manual workflow. Upstream main deployment workflow remains main-only; do not manually dispatch it on this branch.
- Never run upstream npm run build against shared databases: it performs schema push and seed. Phase 2 must separate these operations and inspect seed behavior.
- Preserve upstream LICENSE. Keep changes small, reviewable, and document rationale, test evidence, risks and rollback in this directory.
### Audit register
| ID | Finding | Priority | Phase |
|---|---|---|---|
| A01 | Deal processing/approval routes lack visible record-level authorization; Prisma extension excludes unique lookups and fails open | Critical | 3 |
| A02 | Agent JSON output not strictly validated; status can precede execution | High | 4 |
| A03 | Workflow resume calls engine that starts from trigger | High | 4 |
| A04 | Agent catalog mock and purchase fallback | High | 9 |
| A05 | Audit coverage incomplete | High | 3–4 |
| A06 | Build mutates DB; CI uses shared secrets | High | 1–2 |
| A07 | Limited visible automated tests | High | 2–3 |
| A08 | English-only locale inventory | Medium | 5 |
### Phase 1 acceptance
- [x] Baseline identified and architecture decisions documented.
- [x] Branch and configuration committed and verified by GitHub readback (initial commit 512f192a139fa80326954a3cf7ad1f7905258ff3).
- [ ] Isolated runtime started and verified; no external services reachable.
- [x] Record environment and smoke-test evidence (see terminal validation below); Phase 2 not started.
See dev/README.md. Runtime smoke test passed; final isolation acceptance remains open pending an active egress-denial check.

### Execution log — 2026-12-26
GitHub branch created and README, Compose configuration and inert Cypress workflow read back successfully. Runtime blocker: available execution environment has no Docker executable and cannot resolve github.com for git clone. No runtime tests performed. Next action: use Docker-capable workstation/VM; verify Compose, replica set and isolation before Phase 2 installation validation.

### Runtime validation attempt — 2026-12-26
Added `.github/workflows/uoc-phase1.yml` (commit 2d30176af94e6ecbde8e006abf8a05650aa4e9dd) to use a disposable GitHub-hosted Docker runner without repository service secrets. Run 51962907815 was queued at last check. It checks Compose, Mongo replica readiness, dependency build, Prisma schema validation and local schema push, internal network flag and application HTTP startup, then removes containers and volumes. No seed, production credentials, external service integration, or production deployment. Runtime acceptance remains pending until logs establish success. Runner usage may count against GitHub Actions allowance.

### Terminal validation evidence — run 51962907815
2026-12-26, 14:49 UTC. [GitHub Actions run](https://github.com/absolemlee/crm-basalt/actions/runs/51962907815), job 160660024456: completed successfully; all steps passed. MongoDB replica member PRIMARY; npm ci installed 2,385 packages and audited 2,388; Node v24.24.0; Prisma Client v6.19.3 generated, schema valid, isolated database indexes synchronized by db push. Docker network Internal=true; Next development server ready in 199ms; HTTP 200 at 14:49:13 UTC from inside app container. All three containers, database volume and internal network removed by 14:49:15 UTC.

Limitations: internal network flag verifies configuration, not actual external egress denial or host loopback reachability. No active negative connectivity test was run, so the strict acceptance item 'no external services reachable' remains open. This was a development-server smoke test, not a production Next.js build, seeded installation, authentication, CRUD, tenant isolation or end-to-end functional test. No persistent host or external service was provisioned. No production deployment. Next action: explicitly test egress denial and host loopback exposure before closing Phase 1; Phase 2 requires owner authorization.

Dependency audit: npm reported 137 vulnerabilities (16 low, 40 moderate, 74 high, 7 critical), deprecated packages, and 18 install scripts not covered by allowScripts; checkout action Node 20 deprecation warning and next/font warning. Add audit item A09: dependency vulnerability triage and install-script review, critical, Phase 2; do not expose this baseline publicly. No automatic dependency upgrades applied.

## Phase 2 — installation, dependencies and schema
Owner authorized start 2026-12-26. Phase 1 smoke test passed; outstanding active isolation check included in Phase 2 workflow. Do not certify Phase 1 until this check passes.
- Commit 48ed4b5f37c42bcca32e79422c8c72b935bd1585 separates version sync, DB push and seed from default application build. No lockfile dependency changes. Rollback: revert commit on development branch only.
- Workflow `.github/workflows/uoc-phase2.yml` at 4158b97a680cfb53957557cf404682d824762a87 runs a clean Docker build, lockfile advisory report, schema validation and push on disposable DB, host loopback and negative external TCP check, and production compilation. External package registry access is limited to installation/audit on runner/build, not runtime. A single external TCP test is not exhaustive network penetration testing.
- Seed inspection: upstream admin seed hardcodes an upstream admin email; do not execute. Review complete seed script and create synthetic fixtures before testing authentication or CRM CRUD. No real credentials or data.
- Acceptance: reproducible dependency install, reviewed advisory inventory and remediation plan (critical/high blockers before public exposure), schema validation, safe build separation, production compilation, synthetic fixture and basic authenticated CRM smoke tests. All evidence recorded; no Phase 3 authorization changes yet.
- Known risks: 137 advisories reported in Phase 1, install-script warnings, potential offline Next font/build dependencies. No automatic upgrades or external service activation. Phase 2 in progress; runtime results pending.

### Dependency remediation — owner authorized 2026-12-26
Pause further phase advancement until dependency vulnerabilities are addressed. Created isolated `uoc/dependency-remediation` branch from development. Workflow commit dd906fc280741e70d9fa79b9b4a054c3497991b0 captures full and production-only audit baselines, attempts compatible lockfile-only npm audit fix with lifecycle scripts disabled and no --force, rejects package.json changes, and commits candidate lockfile only on remediation branch. Separate read-only job validates candidate clean container installation, Prisma schema/push and HTTP 200. Audit artifacts include before/after JSON and patch; remaining high/critical packages and fix availability are logged. No merge or production changes authorized by workflow. Candidate is not accepted until results and residual advisories reviewed; major upgrades, overrides or replacements require targeted compatibility tests. Full functional tests and production compilation remain necessary before integration. Existing Phase 2 run may finish as baseline evidence, but no Phase 3 work. GitHub Actions usage may count against allowance.

### Targeted security remediation and blockchain decision — 2026-12-26
Owner authorized remediation recommendations, but reserved decision on Thirdweb/blockchain. No Thirdweb removal, wallet activation or payment transaction authorized. First candidate 593f578 reduced npm findings 137→101 (critical 7→3, high 74→60, moderate 40→35, low 16→3); production-only 130→88. Compatibility validation pending at review. Created separate `uoc/dependency-targeted` branch and workflow 54790a51dcfec6947a792c246533cfda5288a60c to inventory source references and dependency chains, experiment with audit-suggested forward upgrades for Puppeteer/core, PDF.js and Sharp, re-audit, clean install, validate schema and compile. Candidate patch is an artifact, not an accepted merge. No forced upgrades or automatic downgrades. Prisma upgrade requires MongoDB support verification; authentication/email/HTML/Excel replacements require source and compatibility review; do not blindly follow npm downgrade suggestions. Add regression tests and security gate before integrating.
Blockchain source review: Thirdweb provides embedded wallet login, address linking and NextAuth session bridging; SURGE/x402 commerce code is separate and prototype-grade. Critical application-level findings: `lib/thirdweb-auth.ts` has a deterministic known fallback signing key when secret missing; bridge/onboarding routes appear to link an existing account using client-supplied email without independent ownership proof; `lib/surge-x402.ts` mock payment proof validation is not real settlement verification. Do not expose these routes or enable wallet/payment functionality until corrected and tested. Treat these as static findings, not verified exploitation. Evaluate optional wallet/settlement module versus conventional identity and payment providers; AT Protocol does not require blockchain. Owner decision pending; no change to blockchain code in this pass.

### Architecture decision: blockchain deferred — 2026-12-26
Owner authorizes removal of blockchain from current UOC scope. AT Protocol, conventional authentication, CRM, invoicing, and conventional payment architecture remain independent. Preserve upstream history, not active blockchain functionality. Isolated `uoc/blockchain-free` branch from compatible remediation candidate; workflow b7d49fc77e88ef074f48c46bb30f011d558550af removes Thirdweb SDK, wallet login/provider/auth routes, restores conventional login, disables inherited SURGE blockchain settlement and x402 purchase routes, removes selected scripts, hides payment controls, regenerates lockfile, audits and attempts clean installation/schema/production compilation. Compatibility stubs fail closed; existing schema fields remain inert pending review, no destructive migration. Review residual references, direct outbound SURGE calls, billing cron, settings, UI and scripts before acceptance; add tests for conventional authentication, disabled endpoints and absence of blockchain SDK/network traffic. No merge until validated. No live changes.
Future optional Digital Assets and Settlement Service: provider-independent wallet linking, verified ownership, optional stablecoin settlement, x402 agent micropayments, delegated spending limits, contributor compensation, portable credentials and rewards. Separate deployment and permissions from core CRM; conventional payment rails remain supported. Require independent transaction verification, idempotency, reconciliation, consent, key custody/recovery, auditability, jurisdiction/compliance review, tenant isolation and explicit owner approval. No reuse of unsafe wallet account-linking or mock proof verification. No blockchain required for AT Protocol. Revisit only when demonstrated cross-system settlement or asset portability need justifies cost and risk.

### Consolidated Phase 2 operations — 2026-12-26
Owner authorized all eight SITREP operations. Terminal evidence: baseline 51963859899 clean install/schema passed, host loopback failed, egress/build skipped. Compatible remediation 51964228323 passed clean install/schema and HTTP 200. Targeted 51965255258 audit 86→90 total, high 60→49, critical 3 unchanged, production 77; clean install/schema passed; production build failed next/font Google fetch. Blockchain-free 51965785781 commit fe9dff0, SDK removal/lockfile check and clean install/schema passed, production build failed same font fetch; full audit 53 (1 critical,36 high,13 moderate,3 low), production 54 (0 critical,36 high,15 moderate,3 low). Counts fluctuate between audit snapshots; not additive. No candidate merged.
Created uoc/phase2-consolidated from fe9dff0. Smoke test e9101231711cc89ec7763ddf5528ee9b4a90463e creates disposable team/user/lead with random credentials and .invalid addresses, tests anonymous denial, credentials session, lead read, contact create/persistence/delete and retired routes. Workflow 7f30513c2de29b4a670304dd67e98dd581da2317 replaces root Google font with system sans, removes Typekit link, inventories remaining remote font imports, applies targeted forward upgrades plus compatible audit fix, emits full/prod audit and candidate patch, builds clean container and schema, attempts production compilation, checks internal network and active TCP denial, runs synthetic smoke tests, fails acceptance on critical/high or failed tests. CI design deliberately publishes no host ports and probes from inside container; local workstation loopback remains unverified. Single TCP probe is limited evidence. Candidate source/lock changes are artifact only until reviewed. Remaining critical/high findings require individual triage and tested remediation; no claim of full regression or tenant isolation. Additional source finding: leads/list POST explicitly retries without tenant filter; contact DELETE has session-only authorization, track for Phase 3. No production deployment or real credentials. Phase 2 cannot be certified until all gates and residual blockchain review pass; no Phase 3 advancement.
