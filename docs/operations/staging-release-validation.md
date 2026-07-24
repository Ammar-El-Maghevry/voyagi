# Staging Release Validation

The sequence a **future** staging release follows. Steps that publish an image
or deploy are **BLOCKED** until a registry and deployment adapter exist. Local,
provider-neutral equivalents that exist today are called out; nothing here claims
a real staging deployment occurred.

## Sequence

1. **Approved immutable SHA** — full 40-hex commit reachable from `main`
   (validated by `backend-release.yml` → `release-metadata.cjs`).
2. **Successful CI** on that SHA (Backend Quality Gate green).
3. **Build** the production image locally _(exists today)_.
4. **Publish** the immutable image to the registry — **BLOCKED**.
5. **Resolve digest** — record `sha256:<digest>` — **BLOCKED** (needs publish).
6. **Generate final manifest** with the resolved digest
   _(generation exists; digest is a placeholder until publish)_.
7. **Acquire staging lock** — one staging release at a time (workflow
   concurrency).
8. **Migration preflight** — `release-preflight.cjs` migration integrity +
   ordering + count _(exists today)_.
9. **Backup/restore status check** where applicable — **BLOCKED** (needs DB
   provider).
10. **Deploy by digest** to staging — **BLOCKED** (needs adapter).
11. **Liveness check** — `/api/v1/health/live` 200
    _(`verify-release-health.cjs`)_.
12. **Readiness check** — `/api/v1/health/ready` 200.
13. **Authenticated-route check** — protected route returns 401 unauthenticated.
14. **Payment-disabled behaviour** — webhook returns 503
    `PAYMENT_PROVIDER_UNAVAILABLE`.
15. **Swagger exposure check** — `/api/docs` returns 404 in a release build.
16. **Database connectivity** — readiness reflects DB reachability.
17. **Smoke tests** — `scripts/smoke-container.sh` locally; the health verifier
    against a deployed staging URL once deployment exists.
18. **Rollback rehearsal/validation** — confirm the previous digest is a valid
    rollback target _(policy in
    [application-rollback-policy.md](application-rollback-policy.md))_ — **BLOCKED**
    (needs adapter).
19. **Monitoring validation** — confirm logs/metrics/alerts flow — **BLOCKED**
    (needs vendor).
20. **Release result** — record PASS/FAIL with the digest and SHA.

## Local equivalents available today

- Steps 3, 8, 11–17 are exercised locally by
  `scripts/smoke-container.sh` (`pnpm ci:container`) against a **disposable**
  local database and by `verify-release-health.cjs`
  (`pnpm release:health:verify`) against a local URL. These are **not** a real
  staging deployment.

## BLOCKED items

Publish (4–5), deploy (10), backup checks (9), rollback rehearsal (18) and
monitoring validation (19) are BLOCKED until the corresponding provider,
credential or vendor exists.
