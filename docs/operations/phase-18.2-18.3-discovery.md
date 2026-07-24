# Phase 18.2–18.3 Discovery — CI/CD, Monitoring, Staging & Production Release

Read-only inventory of what already exists in the repository and what the
combined phase must add, before any implementation. Every capability is
classified so genuine external requirements are visible as **BLOCKED** rather
than faked.

## Method

Discovery inspected: `.github/workflows`, root and backend `package.json`
scripts, `Dockerfile`, `.dockerignore`, `scripts/smoke-container.sh`, Supabase
configuration and migrations, the migration-history guardrail, health/readiness
endpoints, the pino logging configuration and redaction, request-context
(correlation/request id) middleware, rate limiting, graceful shutdown, the
secret scanner, the format checker, the dependency audit, the test architecture,
`README.md`, `.env.example`, and existing operations docs. No repository
settings, branch-protection rules, GitHub Environments, cloud resources, DNS
records or production projects were assumed — none were verified through an
authenticated command, so all such items are reported as unverified/BLOCKED.

## Classification legend

`IMPLEMENTED` · `MISSING` · `SAFE TO IMPLEMENT NOW` · `REQUIRES PROVIDER` ·
`REQUIRES CREDENTIAL` · `REQUIRES MANUAL APPROVAL` · `BLOCKED` · `NOT APPLICABLE`

## Findings

| #   | Capability                                                                                       | State at discovery                                      | Classification                                                |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------- |
| 1   | PR quality gate (format/lint/typecheck/unit/integration/e2e/build/pgTAP/secret-scan/dep-audit)   | Present in `backend-quality-gate.yml`                   | IMPLEMENTED                                                   |
| 2   | Full-history checkout, frozen lockfile, clean Supabase, clean migrations                         | Present                                                 | IMPLEMENTED                                                   |
| 3   | Local container smoke script                                                                     | `scripts/smoke-container.sh` present, not wired into CI | SAFE TO IMPLEMENT NOW (wire into PR gate)                     |
| 4   | Production Dockerfile hardening (non-root, pinned digest, healthcheck, no build-time migrations) | Present, guarded by `dockerfile.spec.ts`                | IMPLEMENTED                                                   |
| 5   | Immutable release identity (full-SHA tag, no `latest`)                                           | Absent                                                  | SAFE TO IMPLEMENT NOW                                         |
| 6   | Release metadata / release manifest generation + validation                                      | Absent                                                  | SAFE TO IMPLEMENT NOW                                         |
| 7   | Migration checksum manifest (SHA-256, 001–017)                                                   | Absent (only `migration-history.spec.ts` naming guard)  | SAFE TO IMPLEMENT NOW                                         |
| 8   | Release/migration preflight                                                                      | Absent                                                  | SAFE TO IMPLEMENT NOW                                         |
| 9   | Post-release health verification (provider-neutral)                                              | Absent                                                  | SAFE TO IMPLEMENT NOW                                         |
| 10  | Combined provider-neutral release workflow                                                       | Absent                                                  | SAFE TO IMPLEMENT NOW (stops before publish/deploy)           |
| 11  | Container registry (host, credentials, retention, scanning, signing)                             | None selected                                           | REQUIRES PROVIDER / REQUIRES CREDENTIAL → BLOCKED             |
| 12  | Image publication (`docker push` + digest resolution)                                            | None                                                    | REQUIRES PROVIDER → BLOCKED                                   |
| 13  | Deployment adapter (staging/production)                                                          | None                                                    | REQUIRES PROVIDER → BLOCKED                                   |
| 14  | GitHub Environments (staging/production, reviewers, secrets)                                     | Unverified; assumed not configured                      | REQUIRES MANUAL APPROVAL → BLOCKED                            |
| 15  | Staging deployment                                                                               | None                                                    | REQUIRES PROVIDER → BLOCKED                                   |
| 16  | Production approval enforcement + deployment                                                     | None                                                    | REQUIRES MANUAL APPROVAL / REQUIRES PROVIDER → BLOCKED        |
| 17  | Production database provider/project + migration execution                                       | None                                                    | REQUIRES PROVIDER → BLOCKED                                   |
| 18  | Backup automation + restore drills                                                               | None                                                    | REQUIRES PROVIDER → BLOCKED                                   |
| 19  | Structured logging (JSON, correlation id, redaction)                                             | Present via `nestjs-pino` + redaction                   | IMPLEMENTED                                                   |
| 20  | Observability contract (events, retention, PII redaction)                                        | Undocumented                                            | SAFE TO IMPLEMENT NOW (documentation)                         |
| 21  | Metrics/performance contract + monitoring vendor                                                 | No vendor                                               | Contract SAFE TO IMPLEMENT NOW; vendor integration BLOCKED    |
| 22  | Error monitoring vendor                                                                          | No vendor                                               | REQUIRES PROVIDER → BLOCKED (contract documentable now)       |
| 23  | Alerting definitions + paging vendor                                                             | No vendor                                               | Definitions SAFE TO IMPLEMENT NOW; paging integration BLOCKED |
| 24  | Health/readiness/smoke tests                                                                     | Present (`health.*`, smoke script)                      | IMPLEMENTED                                                   |
| 25  | Staging validation sequence                                                                      | Undocumented                                            | SAFE TO IMPLEMENT NOW (documentation + local equivalents)     |
| 26  | Production release procedure                                                                     | Undocumented                                            | SAFE TO IMPLEMENT NOW (documentation); real release BLOCKED   |
| 27  | Post-release verification tooling                                                                | Absent                                                  | SAFE TO IMPLEMENT NOW                                         |
| 28  | Incident-response runbook                                                                        | Absent                                                  | SAFE TO IMPLEMENT NOW                                         |
| 29  | Rollback/recovery procedures                                                                     | Absent                                                  | SAFE TO IMPLEMENT NOW (documentation); real rollback BLOCKED  |
| 30  | Production payment provider                                                                      | Disabled by default; only `TestPaymentProvider` exists  | REQUIRES PROVIDER / REQUIRES CREDENTIAL → BLOCKED             |

## Node.js 20 runtime deprecation annotation

GitHub Actions may annotate some third-party actions that still run on the
Node 20 runtime. This is a **non-blocking tooling follow-up**, not a security
finding. No unrelated action versions were changed in this phase to avoid
untested churn. Tracked as a follow-up in
[phase-18.2-18.3-status.md](phase-18.2-18.3-status.md).

## Conclusion

Everything provider-neutral (release identity, manifests, checksums, preflight,
health verification, the release workflow up to — but not including — publish
and deploy, and every operational contract document) is SAFE TO IMPLEMENT NOW.
Everything that needs a real registry, deployment provider, database provider,
monitoring/paging vendor, DNS/TLS, credentials or human approval is BLOCKED and
documented as such.
