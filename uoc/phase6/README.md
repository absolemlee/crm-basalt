# Phase 6 — Unified interaction and conversation records

Authorized 2026-12-29. Frozen baseline c857db17bdcf64869390ce6ca052b43cd1f5f1b3 (Phase 5 v1.1, 53 gates). Candidate branch uoc/phase6-interactions. No production activation, live migrations, main changes or Phase 7.

## Initial increment
Add UocInteraction metadata index with tenant ownership, agent, channel, direction, source kind and record ID, case and occurrence time. Unique tenant/source/record prevents duplicate index entries. Mameyal receipt and interaction are written in the same existing fenced Mongo transaction as the case and audit. No body, subject pseudonym, transcript or credential duplicated. Legacy receipts are not backfilled by retries; future controlled reconciliation required. Generic tenant policy inventory updated to 45 reviewed models; no public read or write endpoint introduced. Initial test checks real persisted reception events after the existing concurrent retry and lost-receipt fixture, provenance and uniqueness. All 53 inherited gates plus new interaction gate mandatory, zero high/critical unchanged. This is an initial increment, not full Phase 6 certification.

## Remaining scope and acceptance
1. Define conversation identity and explicit participant/resource access; no automatic cross-tenant merging by phone/email. Preserve source authorization and tenant isolation on every projection and read.
2. Add bounded, paginated authenticated timelines with record-level checks, negative authorization tests and audit redaction.
3. Normalize existing email, internal messages, SMS, voice and portal records through reviewed adapters; provenance, idempotency, event ordering and recovery; no live provider provisioning.
4. Define consent, retention, deletion, redaction and historical reconciliation before importing existing content. Transcripts and recordings excluded until explicit policy and authorization.
5. Implement authorized agent context and UI, with tests for revoked access, cross-tenant denial, source deletion, replay and concurrent writes.
6. Validate combined candidate, inspect evidence, preserve rollback and integrate only after full acceptance. No Phase 7 without owner authorization.
