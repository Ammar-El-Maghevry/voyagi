# Database Migration & Release Policy

How database schema changes are released. Migrations are **forward-only** and
**immutable**. No migration is executed against a real staging or production
database in this phase — that is **BLOCKED** until a production database
provider/project exists.

## Immutability

- Migrations `001–017` are frozen. Their bytes are pinned by SHA-256 in
  `supabase/migration-manifest.json` and verified by
  `scripts/verify-migration-manifest.cjs` (`pnpm migrations:manifest:verify`),
  which runs in the PR gate and the release workflow.
- Editing, renaming, deleting, reordering, duplicating, or inserting a migration
  out of sequence fails the manifest verification and blocks the release.
- New schema changes are **new, higher-numbered migrations only** (append-only).
  This phase adds **no** migration 018.

## Forward-only

- No automatic **down** migrations. Recovery is by **forward-fix** (a new
  migration) or, for application faults, application rollback to a revision that
  is compatible with the current schema.
- Application rollback is **forbidden** when it would require the schema to move
  backward (see below and
  [application-rollback-policy.md](application-rollback-policy.md)).

## Expand-and-contract

Schema/application compatibility is preserved by expand-and-contract:

1. **Expand** — add new columns/tables/constraints in a backward-compatible
   migration; deploy application code that tolerates both old and new shapes.
2. **Migrate data** as needed.
3. **Contract** — remove the old shape only in a later release, after all running
   application revisions use the new shape.

This keeps each migration compatible with both the outgoing and incoming
application revision, which is what makes application rollback safe.

## Release preflight requirements

Before a schema-changing release, `release-preflight.cjs` requires:

- migration manifest integrity (checksums match);
- release-manifest migration count/latest agree with the migration manifest;
- a recorded rollback candidate revision;
- **backup confirmation** for schema changes (BLOCKED until a DB provider exists).

## Execution ownership and safety

- **Execution ownership** — migrations are applied by the release pipeline
  against the target database using the provider's migration mechanism, never by
  the application container at boot (the image never runs migrations).
- **Migration approval** — schema changes to production require the production
  environment approval.
- **Maintenance window** — required when a migration is not fully online-safe
  (long locks, rewrites, non-concurrent index builds). Online-safe migrations
  need no window.
- **Timeout & failure handling** — bounded execution; on failure, stop, do not
  deploy the dependent application revision, prefer forward-fix, and record an
  audit entry.
- **Audit records** — actor, SHA, migration ids, start/finish, outcome.

## BLOCKED items

Real migration execution, backup-before-migrate automation, and maintenance-
window orchestration are **BLOCKED** until a production database provider/project
and credentials exist.
