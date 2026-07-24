# Alerting Contract (provider-neutral)

Defines alert severities and conditions for the Voyagi backend. Integrating a
real paging/alerting vendor is **BLOCKED** (REQUIRES PROVIDER). This contract
fixes what we alert on and how alerts are handled, so a future integration only
wires the transport.

## Severity levels

- **SEV-1** — production down or data-integrity/security emergency; immediate
  page, 24/7.
- **SEV-2** — significant degradation or imminent risk; prompt page during and
  outside hours per policy.
- **SEV-3** — minor/contained issue; ticket, business hours.
- **Informational** — noteworthy signal, no action required.

## Alert conditions → severity

| Condition                                                              | Severity    |
| ---------------------------------------------------------------------- | ----------- |
| Service unavailable (liveness failing)                                 | SEV-1       |
| Readiness failing (dependency down)                                    | SEV-1/SEV-2 |
| Elevated 5xx rate beyond budget                                        | SEV-2       |
| Latency increase beyond budget (p95/p99)                               | SEV-2/SEV-3 |
| Database connection failure / pool exhaustion                          | SEV-1       |
| Authentication / JWKS verification failure spike                       | SEV-2       |
| Repeated container restarts (crash loop)                               | SEV-1/SEV-2 |
| Failed release                                                         | SEV-2       |
| Failed rollback                                                        | SEV-1       |
| Failed migration                                                       | SEV-1/SEV-2 |
| Backup failure                                                         | SEV-2       |
| Restore failure                                                        | SEV-1       |
| Secret-scan failure (CI)                                               | SEV-2       |
| Dependency-audit failure (CI)                                          | SEV-3/SEV-2 |
| Payment-provider unavailability (once production payments are enabled) | SEV-2       |

Until production payments are enabled, payment-provider-unavailable is expected
behaviour (disabled mode) and is **informational**, not an alert.

## Handling requirements

- **Evaluation window** — every alert has an explicit window (e.g. "5xx > budget
  for 5 min") to avoid flapping.
- **Deduplication** — repeated firings of the same condition collapse into one
  active alert.
- **Routing** — alerts route to the owning on-call by severity.
- **Escalation** — unacknowledged SEV-1/SEV-2 escalate on a timer.
- **Acknowledgement** — alerts are acknowledged and tracked to resolution.
- **Incident creation** — SEV-1/SEV-2 open an incident (see
  [incident-response-runbook.md](incident-response-runbook.md)).
- **No secret values in alert payloads** — alerts carry safe metadata only
  (condition, severity, service, environment, revision), never secrets or PII.

## BLOCKED items

Paging/alerting vendor integration, routing rules, on-call schedules and real
contact endpoints are **BLOCKED**. This document contains no real phone numbers,
channels or credentials.
