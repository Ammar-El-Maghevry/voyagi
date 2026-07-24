# Deployment Adapter Contract (provider-neutral)

Defines the interface a future, provider-specific deployment adapter must
implement. **No adapter is implemented** because no application-hosting provider
is selected — deployment is **BLOCKED** (REQUIRES PROVIDER). This contract lets
the release pipeline treat deployment as a pluggable, auditable operation once a
provider exists.

## Status

- Staging deployment adapter: **BLOCKED**.
- Production deployment adapter: **BLOCKED**.
- Application rollback execution: **BLOCKED** (contract in
  [application-rollback-policy.md](application-rollback-policy.md)).

## Adapter operation inputs

A deployment adapter operation receives:

- `provider` — adapter/provider name.
- `environment` — `staging` | `production`.
- `imageDigest` — immutable `sha256:<digest>` (never a tag).
- `releaseManifest` — the validated release manifest (see
  `verify-release-manifest.cjs`).
- `deploymentId` — caller-supplied idempotency key.
- `healthUrl`, `readinessUrl` — absolute URLs to verify after rollout.
- `deploymentTimeout` — bounded rollout timeout.
- `concurrencyLock` — per-environment lock token (one deploy at a time).

## Adapter operations

- `currentRevision(environment)` → the live revision/digest.
- `previousRevision(environment)` → the prior revision (rollback target).
- `deploy(input)` → rolls out `imageDigest`, injecting secrets from the
  provider's secret store (never from the manifest, never logged).
- `rolloutStatus(deploymentId)` → progressing | healthy | failed | timed-out.
- `rollback(environment, toRevision)` → re-points to a known-good revision/digest.

## Result and behaviour requirements

- **Structured result** — `{ status, environment, revision, deploymentId,
startedAt, finishedAt, healthy }`; machine-readable and audit-friendly.
- **Idempotency** — repeating an operation with the same `deploymentId` must not
  double-deploy.
- **Audit metadata** — actor, approval reference, commit SHA, image digest,
  timestamps.
- **Secret injection** — secrets come from the provider's secret manager and are
  never echoed to logs or results.
- **Concurrency** — hold the per-environment lock for the entire operation.
- **Non-zero on failure** — any failed rollout, timeout or health failure exits
  non-zero and triggers the rollback decision path.
- **No secret output** — results and logs carry no credentials.

## Supported future flows

- Automatic **staging** deployment after CI + manifest validation.
- Manual **production** approval gate (GitHub Environment reviewers) before
  deploy.
- Production deployment by digest.
- Application rollback to the previous known-good revision.

## Explicitly out of scope for this phase

Implementing any provider adapter, selecting a provider, or performing any real
deployment. Do not implement an adapter without a selected provider.
