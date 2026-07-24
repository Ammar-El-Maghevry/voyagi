# Production Release Procedure

The controlled sequence for a **future** production release. **No real
production release occurs in this phase.** Publication, deployment, approval
enforcement and production migration execution are **BLOCKED** until the
corresponding provider, environment, credential and human approval exist.

## Preconditions

- **Staging success prerequisite** — the exact image **digest** passed staging
  validation (see [staging-release-validation.md](staging-release-validation.md)).
- **Immutable identity** — full 40-hex commit SHA reachable from `main`, and the
  `sha256:<digest>` validated in staging.
- **CI green** on the release SHA.
- **Production-safe configuration validation** passes (fail-fast posture).
- **No `TestPaymentProvider`, no production test payment secret.**

## Sequence

1. **Production approval** — required reviewers approve in the `production`
   GitHub Environment — **BLOCKED** (environment not configured).
2. **Immutable digest promotion** — promote the staging-validated digest; no
   rebuild — **BLOCKED** (needs registry).
3. **Backup confirmation** — a fresh, confirmed pre-migration backup for any
   schema change — **BLOCKED** (needs DB provider).
4. **Migration approval** — schema changes approved and applied by the pipeline,
   forward-only — **BLOCKED** (needs DB provider).
5. **Rollback revision** — record the previous known-good digest as the rollback
   target.
6. **Release lock** — acquire the production concurrency lock; never cancel an
   in-flight release.
7. **Deploy** by digest — **BLOCKED** (needs adapter).
8. **Health/readiness verification** — `verify-release-health.cjs` against the
   production URL (HTTPS required) — liveness + readiness green.
9. **Smoke tests** — auth protected, Swagger disabled, payments-disabled
   behaviour, per the health verifier.
10. **Log/metric verification** — confirm structured logs and metrics flow —
    **BLOCKED** (needs vendor).
11. **Error-rate observation window** — watch 5xx/latency for a bounded window
    against the alerting budgets.
12. **Release audit** — record actor, approval, SHA, digest, migration ids,
    timestamps.
13. **Rollback decision** — if thresholds breach, roll back by digest (or
    forward-fix if a non-reversible schema change shipped) per
    [application-rollback-policy.md](application-rollback-policy.md).
14. **Final release approval** — sign-off that the release is healthy.

## Safety invariants

- Deploy **by digest**, never a tag, never `latest`.
- One production release at a time.
- No production secret is ever accessible to a pull-request workflow.
- The application container never runs migrations at boot.

## BLOCKED items

Approval enforcement, digest promotion/publish, production migration execution,
deployment, monitoring verification, and the release itself are **BLOCKED**.
