import {
  createServer,
  Server,
  IncomingMessage,
  ServerResponse,
} from 'node:http';
import { resolve } from 'node:path';

/**
 * Post-release health-verification guardrails. Uses a LOCAL disposable HTTP
 * server (never a real environment). Loaded via computed `require` from root
 * `scripts/` (two levels above `apps/backend`).
 */
interface HealthModule {
  verifyReleaseHealth(
    input: Record<string, unknown>,
    deps?: Record<string, unknown>,
  ): Promise<{
    checks: { name: string; ok: boolean; detail: string }[];
    ok: boolean;
  }>;
  validateInputs(input: Record<string, unknown>): void;
  HealthCheckError: new (m: string) => Error;
  main(argv: string[]): Promise<number>;
}

const REPO_ROOT = resolve(process.cwd(), '..', '..');
const HEALTH_PATH = resolve(REPO_ROOT, 'scripts', 'verify-release-health.cjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const health = require(HEALTH_PATH) as HealthModule;

const SHA = 'b2e6ea61ea267bdf8261e5c852c3a9b52443d81f';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

function startServer(
  handler: Handler,
): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolvePromise) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((r) => server.close(() => r()));
}

/** A healthy, release-safe posture. */
const healthyHandler: Handler = (req, res) => {
  const url = req.url ?? '';
  if (url === '/api/v1/health/live') {
    res.setHeader('x-voyagi-revision', SHA);
    res.writeHead(200);
    return res.end('{}');
  }
  if (url === '/api/v1/health/ready') {
    res.writeHead(200);
    return res.end('{}');
  }
  if (url === '/api/v1/auth/me') {
    res.writeHead(401);
    return res.end('{}');
  }
  if (url === '/api/docs') {
    res.writeHead(404);
    return res.end('nope');
  }
  if (url === '/api/v1/webhooks/payments/test') {
    res.writeHead(503);
    return res.end(
      JSON.stringify({ error: { code: 'PAYMENT_PROVIDER_UNAVAILABLE' } }),
    );
  }
  res.writeHead(404);
  res.end();
};

describe('verifyReleaseHealth — happy path', () => {
  it('reports HEALTHY when all expectations hold', async () => {
    const { server, baseUrl } = await startServer(healthyHandler);
    try {
      const result = await health.verifyReleaseHealth({
        baseUrl,
        environment: 'staging',
        sha: SHA,
        retries: 2,
        retryDelayMs: 5,
        expectAuthProtected: true,
        expectSwaggerDisabled: true,
        expectPaymentsDisabled: true,
      });
      expect(result.ok).toBe(true);
      expect(result.checks.find((c) => c.name === 'revision')?.ok).toBe(true);
      expect(result.checks.every((c) => c.ok)).toBe(true);
    } finally {
      await close(server);
    }
  });

  it('never logs response bodies (only status metadata in details)', async () => {
    const { server, baseUrl } = await startServer(healthyHandler);
    try {
      const result = await health.verifyReleaseHealth({
        baseUrl,
        environment: 'staging',
        sha: SHA,
        retries: 1,
        retryDelayMs: 5,
        expectPaymentsDisabled: true,
      });
      // The payments body contains the code; the detail must only carry status.
      const detail =
        result.checks.find((c) => c.name === 'payments-disabled')?.detail ?? '';
      expect(detail).toMatch(/status 503/);
      expect(detail).not.toContain('PAYMENT_PROVIDER_UNAVAILABLE');
    } finally {
      await close(server);
    }
  });
});

describe('verifyReleaseHealth — failure detection', () => {
  it('reports UNHEALTHY when readiness is down', async () => {
    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === '/api/v1/health/live') {
        res.writeHead(200);
        return res.end('{}');
      }
      res.writeHead(503);
      res.end('{}');
    });
    try {
      const result = await health.verifyReleaseHealth({
        baseUrl,
        environment: 'staging',
        sha: SHA,
        retries: 1,
        retryDelayMs: 5,
      });
      expect(result.ok).toBe(false);
      expect(result.checks.find((c) => c.name === 'readiness')?.ok).toBe(false);
    } finally {
      await close(server);
    }
  });

  it('reports auth-protected failure when the route is not 401', async () => {
    const { server, baseUrl } = await startServer((req, res) => {
      if (
        req.url === '/api/v1/health/live' ||
        req.url === '/api/v1/health/ready'
      ) {
        res.writeHead(200);
        return res.end('{}');
      }
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(200); // WRONG: should be protected.
        return res.end('{"leak":true}');
      }
      res.writeHead(404);
      res.end();
    });
    try {
      const result = await health.verifyReleaseHealth({
        baseUrl,
        environment: 'staging',
        sha: SHA,
        retries: 1,
        retryDelayMs: 5,
        expectAuthProtected: true,
      });
      expect(result.checks.find((c) => c.name === 'auth-protected')?.ok).toBe(
        false,
      );
    } finally {
      await close(server);
    }
  });

  it('treats a redirect as a failed status and never follows it', async () => {
    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === '/api/v1/health/live') {
        // Attempt to redirect to an external, non-loopback destination. The
        // client must NOT follow it — it must record the 302 itself as a
        // failed (non-200) liveness status.
        res.writeHead(302, { Location: 'http://evil.example.com/live' });
        return res.end();
      }
      res.writeHead(200);
      res.end('{}');
    });
    try {
      const result = await health.verifyReleaseHealth({
        baseUrl,
        environment: 'staging',
        sha: SHA,
        retries: 0,
        retryDelayMs: 1,
        timeoutMs: 500,
      });
      const liveness = result.checks.find((c) => c.name === 'liveness');
      expect(liveness?.ok).toBe(false);
      expect(liveness?.detail).toMatch(/302/);
      expect(liveness?.detail).not.toContain('evil.example.com');
      expect(result.ok).toBe(false);
    } finally {
      await close(server);
    }
  });

  it('times out with bounded retries when nothing is listening', async () => {
    const result = await health.verifyReleaseHealth(
      {
        baseUrl: 'http://127.0.0.1:1',
        environment: 'staging',
        sha: SHA,
        retries: 1,
        retryDelayMs: 1,
        timeoutMs: 50,
      },
      { sleep: () => Promise.resolve() },
    );
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === 'liveness')?.ok).toBe(false);
  });
});

describe('verifyReleaseHealth — input validation', () => {
  it('requires HTTPS for production', () => {
    expect(() =>
      health.validateInputs({
        baseUrl: 'http://x',
        environment: 'production',
        sha: SHA,
      }),
    ).toThrow(/HTTPS/);
    // staging over http is allowed.
    expect(() =>
      health.validateInputs({
        baseUrl: 'http://127.0.0.1:3000',
        environment: 'staging',
        sha: SHA,
      }),
    ).not.toThrow();
  });

  it('rejects an invalid environment and a non-full SHA', () => {
    expect(() =>
      health.validateInputs({
        baseUrl: 'https://x',
        environment: 'dev',
        sha: SHA,
      }),
    ).toThrow();
    expect(() =>
      health.validateInputs({
        baseUrl: 'https://x',
        environment: 'production',
        sha: 'abc',
      }),
    ).toThrow();
  });

  it('validates base-url with the real URL parser (never a prefix check)', () => {
    const badUrls = [
      'https://user:pass@example.com',
      'https://user@example.com',
      'https:// evil host',
      'file:///tmp/example',
      'javascript:alert(1)',
    ];
    for (const baseUrl of badUrls) {
      expect(() =>
        health.validateInputs({ baseUrl, environment: 'staging', sha: SHA }),
      ).toThrow();
    }
  });

  it('rejects URL credentials before any network request occurs', () => {
    expect(() =>
      health.validateInputs({
        baseUrl: 'https://user:pass@example.com',
        environment: 'staging',
        sha: SHA,
      }),
    ).toThrow(/credentials/);
  });

  it('rejects a query-bearing or fragment-bearing base-url', () => {
    expect(() =>
      health.validateInputs({
        baseUrl: 'https://example.com/?x=1',
        environment: 'staging',
        sha: SHA,
      }),
    ).toThrow(/query/);
    expect(() =>
      health.validateInputs({
        baseUrl: 'https://example.com/#frag',
        environment: 'staging',
        sha: SHA,
      }),
    ).toThrow(/fragment/);
  });

  it('production rejects http even though staging allows it', () => {
    expect(() =>
      health.validateInputs({
        baseUrl: 'http://example.com',
        environment: 'production',
        sha: SHA,
      }),
    ).toThrow(/HTTPS/);
  });

  it('never echoes the supplied base-url in a validation error', () => {
    const secretUrl = 'https://user:hunter2@example.com';
    try {
      health.validateInputs({
        baseUrl: secretUrl,
        environment: 'staging',
        sha: SHA,
      });
      throw new Error('expected validateInputs to throw');
    } catch (error) {
      expect((error as Error).message).not.toContain('hunter2');
    }
  });
});

describe('verify-release-health CLI — strict flag allowlist', () => {
  it('rejects an unknown flag rather than silently ignoring it', async () => {
    const code = await health.main([
      '--base-url',
      'http://127.0.0.1:1',
      '--environment',
      'staging',
      '--sha',
      SHA,
      '--unknown-flag',
      'x',
    ]);
    expect(code).toBe(2);
  });

  it('rejects a duplicate flag rather than last-value-wins', async () => {
    const code = await health.main([
      '--base-url',
      'http://127.0.0.1:1',
      '--environment',
      'staging',
      '--environment',
      'production',
      '--sha',
      SHA,
    ]);
    expect(code).toBe(2);
  });
});
