# Phase 18.2–18.3 Status

Classification of every combined-phase capability. `PASS` = implemented and
verified now (provider-neutral). `BLOCKED` = a genuine external requirement
(provider / credential / approval / DNS / TLS / registry / monitoring / backup /
production) is missing. `NOT STARTED` / `NOT APPLICABLE` as noted. Documentation
or local simulation never converts a BLOCKED item to PASS.

## Provider-neutral capabilities (PASS)

| #   | Capability                                                                        | Status     | Evidence                                                                                                                                   |
| --- | --------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | PR quality gate preserved + migration-manifest + container smoke                  | PASS       | `.github/workflows/backend-quality-gate.yml`, `release-workflows.spec.ts`                                                                  |
| 2   | Combined release workflow (no publish/deploy)                                     | PASS       | `.github/workflows/backend-release.yml`                                                                                                    |
| 3   | Immutable release identity + metadata                                             | PASS       | `release-metadata.cjs`, `release-metadata.spec.ts`                                                                                         |
| 4   | Release manifest generate/verify (secret-free)                                    | PASS       | `generate/verify-release-manifest.cjs`, `release-manifest.spec.ts`                                                                         |
| 5   | Migration checksum manifest (SHA-256, 001–017)                                    | PASS       | `scripts/*-migration-manifest.cjs`, `supabase/migration-manifest.json`, `migration-manifest.spec.ts`                                       |
| 6   | Release/migration preflight                                                       | PASS       | `release-preflight.cjs`, `release-preflight.spec.ts`                                                                                       |
| 7   | Post-release health verification                                                  | PASS       | `scripts/verify-release-health.cjs`, `release-health.spec.ts`                                                                              |
| 8   | Container tagging & publication policy                                            | PASS (doc) | `container-registry-contract.md`                                                                                                           |
| 9   | Deployment adapter contract                                                       | PASS (doc) | `deployment-adapter-contract.md`                                                                                                           |
| 10  | GitHub Environments contract                                                      | PASS (doc) | `github-environments-contract.md`                                                                                                          |
| 11  | Migration & rollback policy                                                       | PASS (doc) | `database-migration-release-policy.md`                                                                                                     |
| 12  | Backup/recovery contract                                                          | PASS (doc) | `database-backup-recovery-contract.md`                                                                                                     |
| 13  | Application rollback policy                                                       | PASS (doc) | `application-rollback-policy.md`                                                                                                           |
| 14  | Observability contract + structured logging + revision-aware runtime logging      | PASS       | `observability-contract.md`, `pino-logger.redaction.spec.ts`, `pino-logger.config.spec.ts`, `env.validation.spec.ts`, `app.config.spec.ts` |
| 15  | Metrics/performance contract                                                      | PASS (doc) | `metrics-performance-contract.md`                                                                                                          |
| 16  | Alerting contract                                                                 | PASS (doc) | `alerting-contract.md`                                                                                                                     |
| 17  | Staging validation contract + local equivalents                                   | PASS (doc) | `staging-release-validation.md`                                                                                                            |
| 18  | Production release procedure (documented)                                         | PASS (doc) | `production-release-procedure.md`                                                                                                          |
| 19  | Incident-response runbook                                                         | PASS (doc) | `incident-response-runbook.md`                                                                                                             |
| 20  | Workflow supply-chain security (least-privilege, no PR-target, no publish/deploy) | PASS       | `release-workflows.spec.ts`                                                                                                                |
| 21  | Package scripts (release:_, migrations:manifest:_, ci:*)                          | PASS       | root `package.json`                                                                                                                        |

## Genuinely BLOCKED items (external requirement)

| Capability                                   | Why BLOCKED                              |
| -------------------------------------------- | ---------------------------------------- |
| Real container registry configuration        | REQUIRES PROVIDER + CREDENTIAL           |
| Image publication (`docker push` + digest)   | REQUIRES PROVIDER                        |
| Image signing / provenance service           | REQUIRES PROVIDER + CREDENTIAL           |
| Staging deployment adapter                   | REQUIRES PROVIDER                        |
| Production deployment adapter                | REQUIRES PROVIDER                        |
| GitHub Environment creation/configuration    | REQUIRES MANUAL APPROVAL (repo admin)    |
| Staging deployment                           | REQUIRES PROVIDER                        |
| Production approval enforcement              | REQUIRES MANUAL APPROVAL                 |
| Production deployment                        | REQUIRES PROVIDER                        |
| Production database migration execution      | REQUIRES PROVIDER + CREDENTIAL           |
| Backup automation                            | REQUIRES PROVIDER                        |
| Restore drill                                | REQUIRES PROVIDER                        |
| Monitoring vendor integration                | REQUIRES PROVIDER + CREDENTIAL           |
| Alert/paging vendor integration              | REQUIRES PROVIDER + CREDENTIAL           |
| Production performance validation            | REQUIRES PROVIDER (staging + monitoring) |
| Real application rollback execution          | REQUIRES PROVIDER (adapter)              |
| Final production release                     | REQUIRES all of the above + APPROVAL     |
| Real production payment-provider integration | REQUIRES PROVIDER + CREDENTIAL           |

## Independent-audit corrections applied

An independent verification pass found six defects in the initial
implementation. All six are corrected (code + tests), not merely
re-documented:

1. **CLI flag parsing** — `parseFlags()` previously accepted duplicate flags
   (last-value-wins) and callers silently ignored unknown flags. It now takes
   an explicit per-CLI allowlist and rejects unknown flags, duplicate flags (in
   any `--key value` / `--key=value` combination), empty flag names and empty
   values, failing closed with an option-name-only error message (the supplied
   value is never echoed). Applied to `release-metadata.cjs`,
   `generate-release-manifest.cjs`, `release-preflight.cjs` and
   `verify-release-health.cjs` (which now reuses the shared parser instead of
   its own permissive copy). `verify-release-manifest.cjs`,
   `generate-migration-manifest.cjs` and `verify-migration-manifest.cjs` were
   separately hardened to reject unexpected/duplicated arguments.
2. **`source-url` validation** — replaced a `startsWith("https://")`-equivalent
   prefix check with real WHATWG `URL` parsing (`assertSafeUrl` in
   `release-lib.cjs`): rejects embedded credentials, malformed/whitespace
   hostnames, protocol-relative URLs, and non-https schemes; rejects control
   characters (CR/LF/NUL) checked on the raw string, since the URL parser
   silently strips some of them.
3. **`verify-release-health.cjs` base-url** — same real-URL-parsing treatment;
   additionally rejects a query string or fragment on a base URL and enforces
   HTTPS-only in production while still permitting local `http://` in staging.
4. **Migration manifest schema/algorithm** — `parseManifest()` previously
   accepted any `schemaVersion`/`algorithm` value. It now requires the exact
   supported values, validates every entry's id/timestamp/filename/relative
   path/checksum shape, and rejects duplicate ids/timestamps/filenames/paths,
   absolute paths (POSIX or Windows) and path traversal.
5. **Release workflow smoke step** — `backend-release.yml`'s
   "Container smoke validation" step was a no-op echo. It now sets up the
   Supabase CLI, starts a disposable local Supabase/Postgres stack, and
   actually runs `./scripts/smoke-container.sh` after the trusted-SHA checkout,
   failing the job on any assertion failure; Supabase is stopped afterward with
   an `if: always()` cleanup step.
6. **Revision-aware runtime logging** — was documented but not implemented.
   `RELEASE_SHA` is now a validated optional environment variable (full 40-hex
   lowercase SHA only) attached to structured logs as a non-secret `revision`
   label when present, and omitted entirely when absent.

## Non-blocking follow-ups

- **GitHub Actions Node.js 20 runtime deprecation** — some third-party actions
  may still run on the Node 20 runtime and be annotated as deprecated. This is a
  tooling follow-up, not a security issue. Unrelated action versions were not
  upgraded in this phase to avoid untested churn.

## Migration scope (unchanged)

- Migrations `001–017` unchanged (byte-for-byte); **no migration 018**.
- `supabase/migration-manifest.json` is the checksum record; it does not modify
  any migration SQL.
