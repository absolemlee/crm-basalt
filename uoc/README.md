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
