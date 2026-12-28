# Isolated development runbook
Requires Docker Engine and Compose v2, Git, adequate disk/RAM. Use a dedicated workstation or VM. Never copy upstream .env files or production credentials. No public deployment.
From repository root:
1. Copy uoc/dev/.env.dev.example to uoc/dev/.env.dev and replace each placeholder with a distinct random secret (e.g. openssl rand -hex 32). Do not commit.
2. Run docker compose -f uoc/dev/compose.yaml --profile app config --quiet.
3. Run docker compose -f uoc/dev/compose.yaml up -d mongo mongo-init.
4. Check docker compose -f uoc/dev/compose.yaml logs mongo-init and verify replica set primary with docker compose -f uoc/dev/compose.yaml exec mongo mongosh --quiet --eval 'rs.status().myState'.
5. Phase 2: inspect lockfile and dependency scripts, then build with docker compose -f uoc/dev/compose.yaml --profile app build app. Build needs package registry access; runtime network is internal. Do not supply secrets at build time.
6. Validate Prisma schema using docker compose -f uoc/dev/compose.yaml --profile app run --rm app npx --no-install prisma validate. Inspect schema and seed scripts before explicit local-only db push or seed. Do not run upstream npm run build.
7. Start app only after schema and synthetic seed validation: docker compose -f uoc/dev/compose.yaml --profile app up -d app. Check logs and http://localhost:3100. Verify loopback-only exposure and no external runtime access.
8. Stop with docker compose -f uoc/dev/compose.yaml --profile app down. Add -v ONLY to intentionally delete disposable local database data.
Evidence to record: Docker/Node/Mongo versions, commit SHA, dependency install results, schema validation, replica status, startup logs, network isolation, smoke tests and blockers. Do not record secrets or real user data.
Status (2026-12-27): [Phase 1 regression](https://github.com/absolemlee/crm-basalt/actions/runs/52189600152) and [consolidated Phase 2 acceptance](https://github.com/absolemlee/crm-basalt/actions/runs/52186654576) passed on the certified snapshot. See [UOC authoritative baseline](../README.md). CI verified the internal network, inside-container HTTP 200 and one external TCP denial with no published ports in the consolidated run. Local workstation host-loopback reachability at 127.0.0.1:3100 remains unverified; don't loosen isolation to make it work. The disposable CI environment was removed. No persistent infrastructure or production deployment.
