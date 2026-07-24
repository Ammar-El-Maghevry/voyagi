#!/usr/bin/env node
// Provider-neutral post-release health verification (Phase 18.2–18.3).
//
// Given EXPLICIT inputs (a base URL, environment and release SHA), it probes a
// running deployment's public health surface and asserts release-safe posture:
// liveness up, readiness up, authenticated routes protected, Swagger disabled,
// and payments failing safely when disabled. It contains NO production defaults
// — every target is passed in — and it NEVER logs response bodies (which could
// echo secrets), only safe status metadata.
//
// Production requires HTTPS. Retries are bounded. Any failed expectation exits
// non-zero.
//
// Usage:
//   node scripts/verify-release-health.cjs --base-url https://... \
//     --environment production --sha <40-hex> [--timeout-ms 5000] \
//     [--retries 10] [--retry-delay-ms 500] \
//     [--expect-auth-protected true] [--auth-path /api/v1/auth/me] \
//     [--expect-swagger-disabled true] [--expect-payments-disabled true] \
//     [--revision-header x-voyagi-revision]

"use strict";

const http = require("node:http");
const https = require("node:https");
const {
  parseFlags,
  assertSafeUrl,
  FULL_SHA,
} = require("../apps/backend/scripts/release-lib.cjs");

const ENVIRONMENTS = new Set(["staging", "production"]);
const LIVENESS_PATH = "/api/v1/health/live";
const READINESS_PATH = "/api/v1/health/ready";
const PAYMENTS_WEBHOOK_PATH = "/api/v1/webhooks/payments/test";

// The CLI's exact documented option list — anything else is a hard error.
const ALLOWED_FLAGS = [
  "base-url",
  "environment",
  "sha",
  "timeout-ms",
  "retries",
  "retry-delay-ms",
  "expect-auth-protected",
  "auth-path",
  "expect-swagger-disabled",
  "expect-payments-disabled",
  "revision-header",
];

class HealthCheckError extends Error {
  constructor(message) {
    super(message);
    this.name = "HealthCheckError";
  }
}

/**
 * Default HTTP client. Resolves { status, headers, body } and never throws for
 * an HTTP error status — only for transport failures/timeouts. Body is read for
 * assertion only; callers must not log it.
 */
function defaultRequest(url, { method = "GET", timeoutMs = 5000, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new HealthCheckError("invalid URL"));
      return;
    }
    const client = parsed.protocol === "https:" ? https : http;
    const req = client.request(
      url,
      {
        method,
        timeout: timeoutMs,
        headers: body ? { "content-type": "application/json" } : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers ?? {},
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", (e) =>
      reject(new HealthCheckError(`request failed (${e.code ?? "error"})`)),
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new HealthCheckError("request timed out"));
    });
    if (body) req.write(body);
    req.end();
  });
}

function joinUrl(base, path) {
  return `${base.replace(/\/+$/, "")}${path}`;
}

/**
 * Validate inputs; throw HealthCheckError on any problem. `base-url` is
 * validated with the real WHATWG URL parser (never a prefix/regex check): it
 * must parse, use http/https only, carry a non-empty hostname, carry no
 * embedded credentials, and have no query string or fragment. Production
 * additionally requires https. URL credentials are rejected here — before any
 * network request is made.
 */
function validateInputs(input) {
  if (!ENVIRONMENTS.has(input.environment)) {
    throw new HealthCheckError("environment must be staging or production.");
  }
  if (typeof input.sha !== "string" || !FULL_SHA.test(input.sha)) {
    throw new HealthCheckError("sha must be a full 40-hex commit SHA.");
  }
  let url;
  try {
    url = assertSafeUrl("base-url", input.baseUrl, {
      protocols: ["https:", "http:"],
      allowQuery: false,
      allowFragment: false,
    });
  } catch (error) {
    throw new HealthCheckError(error.message);
  }
  if (input.environment === "production" && url.protocol !== "https:") {
    throw new HealthCheckError("base-url must use HTTPS in production.");
  }
}

async function withRetries(fn, { retries, delayMs, sleep }) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastErr = error;
      if (attempt < retries) await sleep(delayMs);
    }
  }
  throw lastErr;
}

/**
 * Run the health verification. `deps.request` and `deps.sleep` are injectable
 * for tests (local disposable servers). Returns { checks, ok }. Never logs
 * response bodies.
 */
async function verifyReleaseHealth(input, deps = {}) {
  validateInputs(input);
  const request = deps.request ?? defaultRequest;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const timeoutMs = input.timeoutMs ?? 5000;
  const retries = input.retries ?? 10;
  const delayMs = input.retryDelayMs ?? 500;
  const revisionHeader = (
    input.revisionHeader ?? "x-voyagi-revision"
  ).toLowerCase();

  const checks = [];
  const record = (name, ok, detail) => checks.push({ name, ok, detail });

  // Liveness (retried until the deployment is up).
  try {
    const res = await withRetries(
      async () => {
        const r = await request(joinUrl(input.baseUrl, LIVENESS_PATH), {
          timeoutMs,
        });
        if (r.status !== 200)
          throw new HealthCheckError(`liveness status ${r.status}`);
        return r;
      },
      { retries, delayMs, sleep },
    );
    record("liveness", true, "status 200");
    // Optional revision assertion (header only — body is never inspected here).
    const rev = res.headers[revisionHeader];
    if (rev !== undefined) {
      record(
        "revision",
        rev === input.sha,
        rev === input.sha
          ? "revision header matches release SHA"
          : "revision header does not match release SHA",
      );
    }
  } catch (error) {
    record("liveness", false, error.message);
  }

  // Readiness.
  try {
    const r = await request(joinUrl(input.baseUrl, READINESS_PATH), {
      timeoutMs,
    });
    record("readiness", r.status === 200, `status ${r.status}`);
  } catch (error) {
    record("readiness", false, error.message);
  }

  // Authenticated route must be protected (401).
  if (input.expectAuthProtected) {
    const authPath = input.authPath ?? "/api/v1/auth/me";
    try {
      const r = await request(joinUrl(input.baseUrl, authPath), { timeoutMs });
      record(
        "auth-protected",
        r.status === 401,
        `status ${r.status} (expected 401)`,
      );
    } catch (error) {
      record("auth-protected", false, error.message);
    }
  }

  // Swagger must be disabled (404) in a release build.
  if (input.expectSwaggerDisabled) {
    try {
      const r = await request(joinUrl(input.baseUrl, "/api/docs"), {
        timeoutMs,
      });
      record(
        "swagger-disabled",
        r.status === 404,
        `status ${r.status} (expected 404)`,
      );
    } catch (error) {
      record("swagger-disabled", false, error.message);
    }
  }

  // Payments must fail safely when disabled (503 + provider-unavailable code).
  if (input.expectPaymentsDisabled) {
    try {
      const r = await request(joinUrl(input.baseUrl, PAYMENTS_WEBHOOK_PATH), {
        method: "POST",
        timeoutMs,
        body: JSON.stringify({ eventId: "health-probe" }),
      });
      // Inspect the body for the stable code WITHOUT logging its contents.
      const hasCode = r.body.includes("PAYMENT_PROVIDER_UNAVAILABLE");
      record(
        "payments-disabled",
        r.status === 503 && hasCode,
        `status ${r.status} (expected 503 provider-unavailable)`,
      );
    } catch (error) {
      record("payments-disabled", false, error.message);
    }
  }

  const ok = checks.every((c) => c.ok);
  return { checks, ok };
}

function truthy(v) {
  return v === "true" || v === "1" || v === "yes";
}

async function main(argv) {
  let flags;
  try {
    flags = parseFlags(argv, ALLOWED_FLAGS);
  } catch (error) {
    process.stderr.write(`release:health:verify: ${error.message}\n`);
    return 2;
  }
  const input = {
    baseUrl: flags["base-url"],
    environment: flags.environment,
    sha: flags.sha,
    timeoutMs: flags["timeout-ms"] ? Number(flags["timeout-ms"]) : undefined,
    retries: flags.retries ? Number(flags.retries) : undefined,
    retryDelayMs: flags["retry-delay-ms"]
      ? Number(flags["retry-delay-ms"])
      : undefined,
    expectAuthProtected: truthy(flags["expect-auth-protected"]),
    authPath: flags["auth-path"],
    expectSwaggerDisabled: truthy(flags["expect-swagger-disabled"]),
    expectPaymentsDisabled: truthy(flags["expect-payments-disabled"]),
    revisionHeader: flags["revision-header"],
  };
  let result;
  try {
    result = await verifyReleaseHealth(input);
  } catch (error) {
    process.stderr.write(`release:health:verify: ${error.message}\n`);
    return 2;
  }
  for (const c of result.checks) {
    process.stdout.write(
      `  [${c.ok ? "OK" : "FAIL"}] ${c.name}: ${c.detail}\n`,
    );
  }
  process.stdout.write(
    `release:health:verify: ${result.ok ? "HEALTHY" : "UNHEALTHY"}\n`,
  );
  return result.ok ? 0 : 1;
}

module.exports = {
  verifyReleaseHealth,
  validateInputs,
  HealthCheckError,
  LIVENESS_PATH,
  READINESS_PATH,
  main,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
