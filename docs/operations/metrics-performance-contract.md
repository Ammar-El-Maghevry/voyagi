# Metrics & Performance Contract (provider-neutral)

Defines the metrics the Voyagi backend should expose and the labelling rules
around them. Integrating a real metrics/monitoring vendor is **BLOCKED**
(REQUIRES PROVIDER). This contract fixes metric names, label discipline and
performance expectations so a future exporter is a drop-in.

## Metrics

| Metric                                 | Type            | Notes                                 |
| -------------------------------------- | --------------- | ------------------------------------- |
| `http_requests_total`                  | counter         | by method, route, status group        |
| `http_request_errors_total`            | counter         | 5xx (and optionally 4xx) count        |
| `http_request_duration_seconds`        | histogram       | latency; bounded buckets              |
| `http_responses_by_status_group_total` | counter         | 2xx/3xx/4xx/5xx                       |
| `http_active_requests`                 | gauge           | in-flight requests                    |
| `rate_limit_rejections_total`          | counter         | throttled requests                    |
| `auth_failures_total`                  | counter         | authentication failures               |
| `authorization_failures_total`         | counter         | forbidden decisions                   |
| `db_pool_utilization`                  | gauge           | connections in use / max              |
| `db_query_failures_total`              | counter         | failed queries                        |
| `readiness_state`                      | gauge           | 1 ready / 0 not ready                 |
| `event_loop_lag_seconds`               | gauge/histogram | Node event-loop lag                   |
| `process_resident_memory_bytes`        | gauge           | process memory                        |
| `process_cpu_seconds_total`            | counter         | process CPU                           |
| `container_restarts_total`             | counter         | from the orchestrator                 |
| `deployment_revision`                  | gauge/info      | current release revision (commit SHA) |
| `payment_provider_unavailable_total`   | counter         | payments disabled path                |
| `background_job_failures_total`        | counter         | where background jobs apply           |

## Label discipline (mandatory)

- **Bounded cardinality** — labels are limited to low-cardinality dimensions:
  `method`, `route` (the templated path, not the raw URL), `status_group`,
  `environment`, `service`.
- **No user identifiers as labels** — never label a metric with a **user id**,
  **phone number**, **email**, session id, token, or any PII/high-cardinality
  value. These explode cardinality and leak PII.
- **No secrets** in metric names, labels or values.
- **Route, not URL** — use the route template (`/trips/:id`), never the concrete
  path, to keep cardinality bounded.

## Histograms

- Use explicit, bounded buckets for `http_request_duration_seconds`; avoid
  unbounded or per-request buckets.

## Performance baselines and SLOs (placeholders)

- **Performance baseline** — capture p50/p95/p99 latency and error rate for key
  routes before production, from staging load validation.
- **Staging load-validation contract** — a documented load test in staging must
  establish the baseline and confirm no regression before a production release.
- **Production SLOs** — availability and latency SLO targets are placeholders set
  at vendor selection (e.g. p95 latency budget, error-rate budget).

## BLOCKED items

Metrics endpoint wiring to a specific vendor, dashboards, and SLO alerting are
**BLOCKED** until a monitoring vendor is selected.
