# Application Rollback Policy (provider-neutral)

How the running application is rolled back to a known-good revision. Real
rollback execution is **BLOCKED** until a deployment adapter and provider exist
(see [deployment-adapter-contract.md](deployment-adapter-contract.md)). This
policy defines when and how rollback happens once that adapter is in place.

## Principles

- **Rollback by immutable digest** — rollback re-points the environment to a
  previously deployed `sha256:<digest>` (a known-good revision), never a rebuild
  and never a mutable tag.
- **Known-good revision** — the rollback target is the last revision that passed
  post-release verification. It is recorded in the release manifest
  (`rollback.rollbackCandidateRevision`) and required by the preflight for
  production.
- **Rollback candidate validation** — the target digest must still exist in the
  registry (retention guarantees this) and must be schema-compatible with the
  current database.

## Database compatibility (the critical constraint)

- Application rollback is **only** safe when the previous revision is compatible
  with the **current** database schema. Expand-and-contract migrations preserve
  this for one step back.
- **No implicit database rollback** — rolling back the application never rolls
  back the schema. If a release included a non-online, non-backward-compatible
  schema change, application rollback is **forbidden** and recovery is by
  **forward-fix** (see
  [database-migration-release-policy.md](database-migration-release-policy.md)).

## Triggers and thresholds

- **Failure thresholds** — rollback is triggered by failed readiness, a sustained
  elevated 5xx rate, or failed post-release smoke checks within the observation
  window (see [alerting-contract.md](alerting-contract.md)).
- **Rollback timeout** — the rollback rollout itself is bounded; a failed
  rollback escalates to SEV-1 and incident response.

## Governance

- **Approval** — production rollback requires the same approval authority as a
  production deploy (it is a production change).
- **Audit event** — actor, from-digest, to-digest, reason, timestamps.
- **Ownership** — the on-call release owner executes and records the rollback.

## When rollback is forbidden / forward-fix required

- The release contained a destructive or non-backward-compatible schema change.
- The previous digest has aged out of retention (must not happen for the active
  rollback target).
- Data written under the new revision is incompatible with the old revision.

In these cases, **forward-fix** with a new validated release.

## Verification after rollback

- Liveness + readiness green, error rate normal, and
  `scripts/verify-release-health.cjs` (`pnpm release:health:verify`) passes
  against the rolled-back revision.
