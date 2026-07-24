import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

/**
 * Release/migration preflight guardrails. Loaded via computed `require`.
 * The preflight runs against the REAL migration manifest and migrations dir so
 * the integrity check is exercised end-to-end. `process.cwd()` is `apps/backend`.
 */
interface Check {
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED';
  detail: string;
}
interface PreflightModule {
  runPreflight(ctx: Record<string, unknown>): Check[];
  summarize(checks: Check[]): {
    counts: Record<string, number>;
    exitCode: number;
  };
  main(argv: string[]): number;
}

const REPO_ROOT = resolve(process.cwd(), '..', '..');
const PF_PATH = resolve(process.cwd(), 'scripts/release-preflight.cjs');
const GEN_PATH = resolve(
  process.cwd(),
  'scripts/generate-release-manifest.cjs',
);
const MIG_LIB_PATH = resolve(
  REPO_ROOT,
  'scripts',
  'migration-manifest-lib.cjs',
);
interface GenManifestModule {
  buildReleaseManifest(
    i: Record<string, unknown>,
    m: unknown,
  ): Record<string, unknown>;
}
interface MigLibModule {
  computeManifest(dir: string): Record<string, unknown>;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pf = require(PF_PATH) as PreflightModule;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const genManifest = require(GEN_PATH) as GenManifestModule;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const migLib = require(MIG_LIB_PATH) as MigLibModule;

const SHA = 'b2e6ea61ea267bdf8261e5c852c3a9b52443d81f';
const PREV = 'b04be6f415c5583cc41d1f45af999ae431167f73';
const MIGRATIONS_DIR = resolve(REPO_ROOT, 'supabase', 'migrations');
const migrationManifest = migLib.computeManifest(MIGRATIONS_DIR);

function releaseManifest(
  env: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return genManifest.buildReleaseManifest(
    {
      repository: 'Ammar-El-Maghevry/voyagi',
      service: 'voyagi-backend',
      sha: SHA,
      environment: env,
      buildTimestamp: '2026-07-24T00:00:00Z',
      previousRevision: PREV,
      rollbackRevision: PREV,
      ...overrides,
    },
    migrationManifest,
  );
}

function ctx(
  env: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    environment: env,
    releaseManifest: releaseManifest(env),
    migrationManifest,
    migrationsDir: MIGRATIONS_DIR,
    ...extra,
  };
}

function byName(checks: Check[], name: string): Check {
  const c = checks.find((x) => x.name === name);
  if (!c) throw new Error(`missing check ${name}`);
  return c;
}

describe('release preflight — provider-neutral checks pass', () => {
  it('passes identity, migration integrity, tag immutability and health checks', () => {
    const checks = pf.runPreflight(ctx('staging'));
    expect(byName(checks, 'release-manifest-schema').status).toBe('PASS');
    expect(byName(checks, 'release-sha').status).toBe('PASS');
    expect(byName(checks, 'immutable-image-tag').status).toBe('PASS');
    expect(byName(checks, 'migration-integrity').status).toBe('PASS');
    expect(byName(checks, 'health-paths').status).toBe('PASS');
    expect(byName(checks, 'rollback-revision').status).toBe('PASS');
  });
});

describe('release preflight — external requirements are BLOCKED', () => {
  it('blocks on missing registry and deployment adapter, exit code 3', () => {
    const checks = pf.runPreflight(ctx('staging'));
    expect(byName(checks, 'container-registry').status).toBe('BLOCKED');
    expect(byName(checks, 'deployment-adapter').status).toBe('BLOCKED');
    expect(pf.summarize(checks).exitCode).toBe(3);
  });

  it('passes registry/adapter when explicitly declared configured', () => {
    const checks = pf.runPreflight(
      ctx('staging', {
        registryConfigured: true,
        deploymentAdapter: 'example-adapter',
      }),
    );
    expect(byName(checks, 'container-registry').status).toBe('PASS');
    expect(byName(checks, 'deployment-adapter').status).toBe('PASS');
    // With no schema change and rollback present, staging is now READY.
    expect(pf.summarize(checks).exitCode).toBe(0);
  });

  it('requires production approval and staging verification (BLOCKED)', () => {
    const checks = pf.runPreflight(ctx('production'));
    expect(byName(checks, 'staging-verified').status).toBe('BLOCKED');
    expect(byName(checks, 'production-approval').status).toBe('BLOCKED');
  });

  it('requires a confirmed backup before a schema change (BLOCKED)', () => {
    const checks = pf.runPreflight(ctx('staging', { schemaChange: true }));
    expect(byName(checks, 'backup-confirmation').status).toBe('BLOCKED');
    const ok = pf.runPreflight(
      ctx('staging', { schemaChange: true, backupConfirmed: true }),
    );
    expect(byName(ok, 'backup-confirmation').status).toBe('PASS');
  });
});

describe('release-preflight CLI — strict flag allowlist', () => {
  const MIGRATIONS_MANIFEST_PATH = resolve(
    REPO_ROOT,
    'supabase',
    'migration-manifest.json',
  );
  const tmpDir = mkdtempSync(join(tmpdir(), 'voyagi-preflight-'));
  const releaseManifestPath = join(tmpDir, 'release-manifest.json');
  writeFileSync(
    releaseManifestPath,
    JSON.stringify(releaseManifest('staging')),
  );
  afterAll(() => rmSync(tmpDir, { recursive: true, force: true }));

  const baseArgs = [
    '--release-manifest',
    releaseManifestPath,
    '--migrations-manifest',
    MIGRATIONS_MANIFEST_PATH,
    '--environment',
    'staging',
  ];

  it('accepts its exact documented option set', () => {
    // BLOCKED (exit 3) is expected — no registry/adapter configured — but the
    // flags themselves must parse without error.
    expect(pf.main(baseArgs)).toBe(3);
  });

  it('rejects an unknown flag rather than silently ignoring it', () => {
    expect(pf.main([...baseArgs, '--unknown-flag', 'x'])).toBe(2);
  });

  it('rejects a duplicate flag rather than last-value-wins', () => {
    expect(pf.main([...baseArgs, '--environment', 'production'])).toBe(2);
  });
});

describe('release preflight — hard failures', () => {
  it('FAILs when production would run the test payment provider', () => {
    const checks = pf.runPreflight(ctx('production', { paymentsMode: 'test' }));
    expect(byName(checks, 'production-payments-mode').status).toBe('FAIL');
    expect(pf.summarize(checks).exitCode).toBe(1);
  });

  it('FAILs when the manifest environment disagrees with the requested one', () => {
    const checks = pf.runPreflight({
      environment: 'production',
      releaseManifest: releaseManifest('staging'),
      migrationManifest,
      migrationsDir: MIGRATIONS_DIR,
    });
    expect(byName(checks, 'environment-consistency').status).toBe('FAIL');
  });

  it('FAILs when migration integrity is broken (wrong manifest)', () => {
    const tampered = JSON.parse(JSON.stringify(migrationManifest)) as {
      migrations: { sha256: string }[];
    };
    tampered.migrations[0].sha256 = 'f'.repeat(64);
    const checks = pf.runPreflight({
      environment: 'staging',
      releaseManifest: releaseManifest('staging'),
      migrationManifest: tampered,
      migrationsDir: MIGRATIONS_DIR,
    });
    expect(byName(checks, 'migration-integrity').status).toBe('FAIL');
  });

  it('FAILs production without a rollback revision', () => {
    const rm = releaseManifest('production') as {
      rollback: Record<string, unknown>;
    };
    rm.rollback.rollbackCandidateRevision = null;
    const checks = pf.runPreflight({
      environment: 'production',
      releaseManifest: rm,
      migrationManifest,
      migrationsDir: MIGRATIONS_DIR,
    });
    expect(byName(checks, 'rollback-revision').status).toBe('FAIL');
  });
});
