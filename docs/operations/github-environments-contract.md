# GitHub Environments Contract (provider-neutral)

Documents the GitHub Environments the release pipeline **expects** for staging
and production. These environments are **not claimed to exist** — configuring
them requires repository-admin access and human approval and is **BLOCKED**
(REQUIRES MANUAL APPROVAL). No environment was created or verified via an
authenticated command in this phase.

## Environments

### `staging`

- Deployment branch/tag rule: releases target a commit reachable from `main`.
- Reviewers: optional; staging may auto-deploy after CI.
- Concurrency: one active staging deployment at a time.
- Variables (by name): `SERVICE_NAME`, `IMAGE_REPOSITORY`, `PUBLIC_BASE_URL`.
- Secrets (by name, provider-supplied): `DATABASE_URL`, `SUPABASE_URL`,
  registry push credential (or OIDC role), monitoring ingest key. **Values are
  BLOCKED** until a provider and credentials exist.

### `production`

Stricter than staging. Required protections:

- **Required reviewers** — human approval before any deploy.
- **Approval timeout** — a bounded wait for approval; expiry cancels the deploy.
- **Deployment branch/tag rule** — protected `main` (or signed release tags) only.
- **Concurrency** — one production deployment at a time; never cancel in flight.
- **Immutable commit SHA** — full 40-hex SHA, reachable from `main`.
- **Immutable image digest** — deploy by `sha256:<digest>`, never a tag.
- **Successful CI** on the selected SHA.
- **Successful staging verification** for the same digest.
- **Backup confirmation** before any schema change.
- **Rollback revision** recorded before deploy.
- **No `TestPaymentProvider`**, **no production test payment secret**.
- **Production-safe configuration validation** must pass (fail-fast on unsafe
  config, as enforced by the container today).
- **Audit metadata** — actor, approval reference, SHA, digest, timestamps.

## Credentials and identity

- **OIDC preferred** over long-lived secrets: exchange a short-lived token with
  the registry/provider rather than storing static credentials.
- **Short-lived credentials** scoped to the single environment.
- **Audit trail** — every approval and deployment is recorded.
- **Environment isolation** — staging secrets never grant production access, and
  vice versa.

## Pull-request safety

- **Forbidden PR access to production secrets** — the PR quality gate runs
  without any environment and reads no `secrets.*`; it can never obtain
  production credentials. `pull_request_target` is forbidden.

## Explicitly out of scope for this phase

Creating or configuring any GitHub Environment, adding reviewers, or storing any
variable/secret value. All remain BLOCKED.
