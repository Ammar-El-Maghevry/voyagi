# Incident Response Runbook

How the team responds to production incidents for the Voyagi backend. This
document contains **no real phone numbers, private channels or credentials** —
routing endpoints are configured with the alerting/paging vendor (BLOCKED).

## Detection

- Alerts from the [alerting-contract.md](alerting-contract.md) conditions,
  failed release/rollback signals, readiness failures, or user reports.

## Severity

- Classify per the alerting contract: **SEV-1** (down / data / security),
  **SEV-2** (significant degradation), **SEV-3** (minor), informational.

## Ownership

- The on-call release owner is the **incident commander** until formally handed
  off. They coordinate; they do not have to fix it personally.

## Communication

- Open an incident channel/record, post a short status, and update on a cadence
  matched to severity. Keep a running timeline.

## Containment

- Stop the bleeding first: pause further releases, scale/limit, or shed load as
  appropriate.

## Recovery paths

- **Rollback** — roll back the application by digest when the previous revision
  is schema-compatible ([application-rollback-policy.md](application-rollback-policy.md)).
- **Forward-fix** — when a non-reversible schema change shipped, fix forward with
  a new validated release.

## Incident types

- **Database incident** — connection failures/pool exhaustion → check the DB
  provider, connections, and recent migrations; consider restore only via
  [database-backup-recovery-contract.md](database-backup-recovery-contract.md)
  (approved, non-destructive, verified).
- **Payment incident** — provider unavailability once payments are enabled; until
  then payments are disabled by design.
- **Authentication incident** — JWKS/verification failures → check identity
  provider and key rotation; never log tokens.
- **Secret exposure** — rotate the exposed secret immediately, invalidate
  sessions/keys, audit access, and follow disclosure policy. The secret scanner
  (`pnpm security:secrets`) is a preventive gate.
- **Registry compromise** — freeze publication, rotate registry credentials,
  verify image provenance/signatures, and redeploy only verified digests.
- **Failed migration** — stop, do not deploy the dependent revision, prefer
  forward-fix, restore only if data integrity is at risk (approved).
- **Failed backup / failed restore** — SEV-2/SEV-1; escalate, and do not proceed
  with schema changes until backups are confirmed.

## Evidence and review

- **Evidence collection** — capture logs (secret-free), metrics snapshots,
  release manifest, and the timeline.
- **Timeline** — record detection → mitigation → resolution with timestamps.
- **Post-incident review** — blameless; produce action items and track them.

## Routing (configured at vendor selection — BLOCKED)

On-call schedules, escalation policies, channels and contact endpoints are
configured with the paging vendor and are **BLOCKED** until one is selected.
