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
- [ ] Record environment and smoke-test evidence; then Phase 2.
See dev/README.md. Runtime not yet verified; no installation or tests claimed.

### Execution log — 2026-12-26
GitHub branch created and README, Compose configuration and inert Cypress workflow read back successfully. Runtime blocker: available execution environment has no Docker executable and cannot resolve github.com for git clone. No runtime tests performed. Next action: use Docker-capable workstation/VM; verify Compose, replica set and isolation before Phase 2 installation validation.

### Runtime validation attempt — 2026-12-26
Added `.github/workflows/uoc-phase1.yml` (commit 2d30176af94e6ecbde8e006abf8a05650aa4e9dd) to use a disposable GitHub-hosted Docker runner without repository service secrets. Run 51962907815 was queued at last check. It checks Compose, Mongo replica readiness, dependency build, Prisma schema validation and local schema push, internal network flag and application HTTP startup, then removes containers and volumes. No seed, production credentials, external service integration, or production deployment. Runtime acceptance remains pending until logs establish success. Runner usage may count against GitHub Actions allowance.
