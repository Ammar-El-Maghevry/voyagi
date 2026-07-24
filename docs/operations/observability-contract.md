# Observability Contract (provider-neutral)

Defines the telemetry the Voyagi backend must emit and the guarantees around it.
The foundations (structured logs, correlation ids, redaction) are **IMPLEMENTED**
today via `nestjs-pino`. Selecting or connecting a monitoring/tracing vendor is
**BLOCKED** (REQUIRES PROVIDER). No monitoring API key is added.

## Structured application logs (implemented)

- **Structured & machine-readable** — JSON in all non-development runs (the
  production image always logs JSON; `pino-pretty` is a dev-only dependency).
- **Secret-free / credential-free** — the logger redacts and removes
  `authorization`, `cookie` and `set-cookie`; query strings are stripped from
  logged URLs so tokens in query params are never written. Enforced by
  `pino-logger.redaction.spec.ts`. **No raw database connection strings** are
  logged (fail-fast config errors are secret-free, proven by the container smoke
  test).
- **Request/correlation id** — every request carries a request id and a
  correlation id (`request-context/*`), echoed on responses and attached to logs.
- **Service/environment labels** — logs are tagged with `service` and
  `environment` (`customProps`).
- **Release-revision metadata (implemented)** — the optional `RELEASE_SHA`
  environment variable is validated at startup (`env.validation.ts`: must be a
  full 40-character lowercase hexadecimal commit SHA; abbreviated SHAs, branch
  names, and whitespace/control characters are rejected; never inferred from
  Git at runtime). When present, `app.config.ts` exposes it as
  `releaseSha`, and `pino-logger.config.ts` attaches it to every structured log
  record as a non-secret `revision` label alongside `service`/`environment`/
  `correlationId`. When absent, the field is omitted entirely (never logged as
  empty). Proven by `env.validation.spec.ts`, `app.config.spec.ts` and
  `pino-logger.config.spec.ts` (revision-aware custom properties).

## Events that must be observable

- HTTP request/response (method, path without query, status, duration).
- Startup and graceful-shutdown events.
- **Failed configuration** events (fail-fast, secret-free).
- **Health/readiness transitions** (up ↔ down).
- **Authentication failures** and **authorization failures** (no token values,
  no PII beyond a subject identifier where safe).
- **Payment-provider-unavailable** events (payments disabled).
- **Database pool failures** / exhaustion.
- **Migration/release audit** events (SHA, migration ids, actor) — from the
  pipeline, not the app.

## Redaction and PII

- Never log secrets, tokens, passwords, cookies, `Authorization` headers, or
  connection strings.
- Never log full payment payloads or webhook signatures.
- PII (phone, email) must not appear in logs except where strictly necessary and
  minimized; never as a metric label (see
  [metrics-performance-contract.md](metrics-performance-contract.md)).

## Retention

- **Log retention contract** — a documented retention window at the log sink
  (placeholder until a vendor is selected), long enough for incident forensics
  and short enough to bound PII exposure.

## Metrics and tracing (contracts)

- **Metrics** — see [metrics-performance-contract.md](metrics-performance-contract.md).
- **Tracing** — spans should propagate the correlation id; export is
  **vendor-neutral** (e.g. OpenTelemetry) so no vendor lock-in. Vendor
  integration is BLOCKED.
- **Vendor-neutral export** — telemetry is emitted in a portable form; shipping
  it to a specific backend is configured at vendor-selection time.

## BLOCKED items

Monitoring vendor integration, tracing backend, log-sink configuration and any
real ingest key are **BLOCKED**.
