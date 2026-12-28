# Phase 4 — Shared agent identity and capability registry
Status: authorized, architecture commencement; implementation and validation pending.
Baseline: certified Phase 3 source 0b1257709dab006ae85be41fef4c19b9bc0f14b8; handoff 3c5c1b3416de038787e8b335f12bde93c996821b.
## Architecture and work packages
1. Inventory existing agent models, workflow engine, approval routes, execution and audit boundaries; preserve Phase 3 controls.
2. Persistent agent identity independent of mutable display name, typed personal/reception/specialist roles, owner and lifecycle; organization memberships explicitly granted, never inferred from email or role.
3. Versioned capability registry with typed input/output schemas, risk classification, side-effect classification, approval policy and disabled-by-default unknown capabilities.
4. Delegated authorization: intersect actor, agent, tenant, capability and resource permissions; deny missing/revoked/expired grants; no cross-tenant ambient authority or transitive escalation. Recheck at execution and resume.
5. A02: strict runtime validation of model outputs; untrusted output cannot set execution success or grant authority. A03: resume from persisted checkpoint, not trigger; atomic claims, idempotency, uncertain external result held for review. A05: append audit events for decisions, delegation, denial, approval, execution and outcome; redact secrets.
6. Synthetic tests and immutable acceptance workflow; no live integrations, provisioning or production.
## Acceptance
Unique stable identities; lifecycle revocation; explicit scoped memberships; versioned schema validation; unknown capabilities denied; cross-tenant and cross-agent escalation denied; approval bound to exact action; concurrent replay and resume regression; audit completeness and redaction; no side effects on denial; all Phase 3 gates preserved; zero critical/high in both dependency audits. Validate exact committed source before integration. No Phase 5 commencement without owner authorization.
## Open design decisions
Agent identity/address mapping, capability taxonomy, storage and checkpoint model, delegation depth, retention and audit access. Email/DID identifiers are optional metadata at this phase, not provisioned resources. Use synthetic identities and mock capabilities. No destructive migration; additive schema changes only after review.

## Initial source audit and containment
Inspected prisma/schema.prisma, deal process/approval routes, lib/agents/deal-agent.ts, deal-policy.ts and lib/workflow/engine.ts. Human presence/skills are user-linked; workflow executions store progress but engine initializes empty queue/logs on every invocation; resume clears schedule then restarts trigger, no atomic claim. Deal policy validates several payloads, other proposed actions remain generic; full-response JSON now required and bounded to 100000 characters. Legacy scheduled resume now atomically marks due execution failed for review rather than replaying side effects (aa5ba21); this intentionally suspends automatic delayed continuation on candidate only, not a completed A03 fix. Need inspect other engine callers and implement durable checkpoint and claims, strict per-capability schemas, identity and delegation persistence. No runtime validation yet; do not integrate. Existing Phase 3 controls unchanged.
