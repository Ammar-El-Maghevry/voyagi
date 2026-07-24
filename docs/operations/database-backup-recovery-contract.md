# Database Backup & Recovery Contract (provider-neutral)

Defines backup and restore requirements for the Voyagi production database.
Actual backup automation and restore drills are **BLOCKED** until a production
database provider/project exists (REQUIRES PROVIDER / REQUIRES CREDENTIAL). This
contract states what must be true before any schema change reaches production.

## Backup requirements

- **Provider backup requirement** — the production database must have
  provider-native continuous/point-in-time backups enabled.
- **Backup options** — both a **provider-native** snapshot/PITR capability and a
  **logical** dump (e.g. `pg_dump`) for portability.
- **Pre-migration backup** — a fresh, confirmed backup (a `restorePointId`) is
  required immediately before any schema-changing migration. The release
  preflight requires backup confirmation for schema changes.
- **Encryption** — backups encrypted at rest and in transit.
- **Retention** — a documented retention window sufficient to cover the
  detection window for data corruption (placeholder; set at provider selection).
- **Access control** — backups accessible only to authorized operators; restore
  actions are privileged and audited.

## Restore requirements

- **Restore-point identity** — every backup yields a stable `restorePointId`.
- **Restore approval** — restoring production requires explicit human approval.
- **Restore verification** — after restore, verify schema version, row-count
  sanity, and application readiness before serving traffic.
- **Restore drills** — periodic rehearsals into a disposable target to prove the
  backups are usable and to measure timings.
- **No automatic destructive restore** — a restore that overwrites live data is
  never automatic; it is a deliberate, approved, audited operation.

## Objectives (placeholders until provider selection)

- **RPO** (max acceptable data loss): _TBD at provider selection_.
- **RTO** (max acceptable downtime): _TBD at provider selection_.

## Compatibility and communication

- **Schema/revision compatibility** — a restored schema must be paired with an
  application revision compatible with it (see
  [database-migration-release-policy.md](database-migration-release-policy.md)).
- **Incident communication** — restores are incidents; follow
  [incident-response-runbook.md](incident-response-runbook.md).

## BLOCKED items

Backup automation, retention configuration, encryption keys, restore drills, and
RPO/RTO commitments are **BLOCKED** until a production database provider/project
and credentials exist.
