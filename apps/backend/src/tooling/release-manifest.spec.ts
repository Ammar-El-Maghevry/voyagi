import { resolve } from 'node:path';

/**
 * Release-manifest generation and validation guardrails. Loaded via computed
 * `require` paths (untyped CommonJS). `process.cwd()` is `apps/backend`.
 */
interface GenModule {
  buildReleaseManifest(
    input: Record<string, unknown>,
    migrationManifest: unknown,
  ): Record<string, unknown>;
  main(argv: string[]): number;
}
interface VerifyModule {
  validateReleaseManifest(m: unknown): string[];
  IMAGE_REPOSITORY_PLACEHOLDER: string;
  IMAGE_DIGEST_PLACEHOLDER: string;
}

const GEN_PATH = resolve(
  process.cwd(),
  'scripts/generate-release-manifest.cjs',
);
const VERIFY_PATH = resolve(
  process.cwd(),
  'scripts/verify-release-manifest.cjs',
);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const gen = require(GEN_PATH) as GenModule;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const verify = require(VERIFY_PATH) as VerifyModule;

const SHA = 'b2e6ea61ea267bdf8261e5c852c3a9b52443d81f';
const PREV = 'b04be6f415c5583cc41d1f45af999ae431167f73';
const REAL_DIGEST = 'sha256:' + 'a'.repeat(64);
const migrationManifest = {
  schemaVersion: '1.0.0',
  algorithm: 'sha256',
  migrationCount: 17,
  firstMigration: '001',
  latestMigration: '017',
  migrations: Array.from({ length: 17 }, (_, i) => ({
    id: String(i + 1).padStart(3, '0'),
    file: `x_${String(i + 1).padStart(3, '0')}.sql`,
    path: `supabase/migrations/x_${String(i + 1).padStart(3, '0')}.sql`,
    sha256: 'a'.repeat(64),
  })),
};

const baseInput = {
  repository: 'Ammar-El-Maghevry/voyagi',
  service: 'voyagi-backend',
  sha: SHA,
  environment: 'staging',
  buildTimestamp: '2026-07-24T00:00:00Z',
  previousRevision: PREV,
  rollbackRevision: PREV,
};

function build(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return gen.buildReleaseManifest(
    { ...baseInput, ...overrides },
    migrationManifest,
  );
}

describe('buildReleaseManifest', () => {
  it('produces a schema-valid, blocked, secret-free manifest', () => {
    const m = build();
    expect(verify.validateReleaseManifest(m)).toEqual([]);
    expect(m.releaseStatus).toBe('validated-not-published');
    expect(m.publicationStatus).toBe('publication-blocked');
    expect(m.deploymentStatus).toBe('deployment-blocked');
  });

  it('is deterministic for identical inputs', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
  });

  it('carries the immutable SHA tag and the pending digest placeholder', () => {
    const m = build() as { image: { immutableTag: string; digest: string } };
    expect(m.image.immutableTag).toBe('sha-' + SHA);
    expect(m.image.digest).toBe(verify.IMAGE_DIGEST_PLACEHOLDER);
  });

  it('mirrors the migration count and latest id', () => {
    const m = build() as {
      migrations: { count: number; latest: string; ids: string[] };
    };
    expect(m.migrations.count).toBe(17);
    expect(m.migrations.latest).toBe('017');
    expect(m.migrations.ids).toHaveLength(17);
  });

  it('marks approval required only for production', () => {
    expect(
      (build() as { approval: { required: boolean } }).approval.required,
    ).toBe(false);
    expect(
      (
        build({ environment: 'production' }) as {
          approval: { required: boolean };
        }
      ).approval.required,
    ).toBe(true);
  });
});

describe('validateReleaseManifest — schema', () => {
  it('rejects a mutable latest image tag', () => {
    const m = build() as { image: Record<string, unknown> };
    m.image.immutableTag = 'latest';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /latest|immutableTag/,
    );
  });

  it('rejects a manifest whose blocked publication claims a real digest', () => {
    const m = build() as { image: Record<string, unknown> };
    m.image.digest = 'sha256:' + 'a'.repeat(64);
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /publication-blocked/,
    );
  });

  it('rejects an invalid commit SHA', () => {
    const m = build() as Record<string, unknown>;
    m.commitSha = 'abc';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(/commitSha/);
  });
});

describe('generate-release-manifest CLI — strict flag allowlist', () => {
  const REPO_ROOT_2 = resolve(process.cwd(), '..', '..');
  const REAL_MIGRATIONS_MANIFEST = resolve(
    REPO_ROOT_2,
    'supabase',
    'migration-manifest.json',
  );
  const baseArgs = [
    '--repository',
    'Ammar-El-Maghevry/voyagi',
    '--service',
    'voyagi-backend',
    '--sha',
    SHA,
    '--environment',
    'staging',
    '--build-timestamp',
    '2026-07-24T00:00:00Z',
    '--migrations-manifest',
    REAL_MIGRATIONS_MANIFEST,
  ];

  it('accepts its exact documented option set', () => {
    expect(gen.main(baseArgs)).toBe(0);
  });

  it('rejects an unknown flag rather than silently ignoring it', () => {
    expect(gen.main([...baseArgs, '--unknown-flag', 'x'])).not.toBe(0);
  });

  it('rejects a duplicate flag rather than last-value-wins', () => {
    expect(gen.main([...baseArgs, '--repository', 'other/other'])).not.toBe(0);
  });
});

describe('validateReleaseManifest — secret and unsafe-value rejection', () => {
  it('rejects a secret-bearing key (password/token/secret/apiKey)', () => {
    for (const key of [
      'password',
      'apiToken',
      'clientSecret',
      'apiKey',
      'privateKey',
    ]) {
      const m = build() as Record<string, unknown>;
      (m as Record<string, unknown>)[key] = 'x';
      expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
        /forbidden secret-bearing key/,
      );
    }
  });

  it('rejects a database connection string value', () => {
    const m = build() as { provenance: Record<string, unknown> };
    // Split across concatenation so the repo secret scanner does not flag this
    // deliberate negative-test fixture; the runtime value is a full DB URL.
    m.provenance.source =
      'postgresql://user:' + 'pass@db.prod.example.com:5432/app';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /credentialed-db-url/,
    );
  });

  it('rejects an embedded private key', () => {
    const m = build() as { provenance: Record<string, unknown> };
    // Split so the secret scanner does not match this test-only marker.
    m.provenance.source = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(/private-key/);
  });

  it('rejects a local absolute path value', () => {
    const m = build() as { provenance: Record<string, unknown> };
    m.provenance.source = '/home/amak/.aws/credentials';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /local-absolute-path/,
    );
  });
});

describe('validateReleaseManifest — file: URL rejection (recursive, case-insensitive)', () => {
  it('rejects a file: value in provenance.source', () => {
    const m = build() as { provenance: Record<string, unknown> };
    m.provenance.source = 'file:///etc/passwd';
    const problems = verify.validateReleaseManifest(m);
    expect(problems.join(' ')).toMatch(/file-url/);
    expect(problems.join(' ')).toMatch(/\$\.provenance\.source/);
  });

  it('rejects a file: value in image.repository', () => {
    const m = build() as { image: Record<string, unknown> };
    m.image.repository = 'file:///tmp/image';
    const problems = verify.validateReleaseManifest(m);
    expect(problems.join(' ')).toMatch(/file-url/);
    expect(problems.join(' ')).toMatch(/\$\.image\.repository/);
  });

  it('rejects a file: value in an arbitrary top-level field', () => {
    const m = build() as Record<string, unknown>;
    m.note = 'file:///tmp/release-manifest.json';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(/file-url/);
  });

  it('rejects a file: value nested inside an object', () => {
    const m = build() as Record<string, unknown>;
    m.nested = { deep: { value: 'FILE:///C:/Users/example/secret.txt' } };
    const problems = verify.validateReleaseManifest(m);
    expect(problems.join(' ')).toMatch(/file-url/);
    expect(problems.join(' ')).toMatch(/\$\.nested\.deep\.value/);
  });

  it('rejects a file: value inside an object inside an array', () => {
    const m = build() as Record<string, unknown>;
    m.items = [{ ok: 'fine' }, { path: 'file://localhost/etc/passwd' }];
    const problems = verify.validateReleaseManifest(m);
    expect(problems.join(' ')).toMatch(/file-url/);
    expect(problems.join(' ')).toMatch(/\$\.items\[1\]\.path/);
  });

  it('rejects the uppercase FILE scheme', () => {
    const m = build() as { provenance: Record<string, unknown> };
    m.provenance.source = 'FILE:///etc/passwd';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(/file-url/);
  });

  it('rejects a file: value with leading whitespace before the scheme', () => {
    const m = build() as { provenance: Record<string, unknown> };
    m.provenance.source = '   file:/etc/passwd';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(/file-url/);
  });

  it('rejects file://localhost/... and single-slash file:/... variants', () => {
    for (const value of [
      'file:/etc/passwd',
      'file://localhost/etc/passwd',
      'file:///etc/passwd',
    ]) {
      const m = build() as { provenance: Record<string, unknown> };
      m.provenance.source = value;
      expect(verify.validateReleaseManifest(m).join(' ')).toMatch(/file-url/);
    }
  });

  it('never echoes the rejected path in the error message', () => {
    const m = build() as { provenance: Record<string, unknown> };
    m.provenance.source = 'file:///etc/passwd';
    const message = verify.validateReleaseManifest(m).join(' ');
    expect(message).not.toContain('/etc/passwd');
    expect(message).not.toContain('file:///etc/passwd');
  });

  it('does not false-positive on a normal https URL whose path/query merely contains the text "file:"', () => {
    const m = build() as { provenance: Record<string, unknown> };
    m.provenance.source = 'https://example.com/download?note=file:something';
    expect(
      verify.validateReleaseManifest(m).filter((p) => p.includes('file-url')),
    ).toEqual([]);
  });
});

/**
 * Digest / release-state consistency matrix.
 *
 * The pending placeholder digest is valid ONLY for the fully blocked state:
 * publicationStatus=publication-blocked AND deploymentStatus=deployment-blocked.
 * Any state that has progressed beyond that — publicationStatus=published, or
 * any deploymentStatus other than deployment-blocked (deployed,
 * staging-verified, production-released) — requires a real
 * `sha256:<64 lowercase hex>` digest instead. A deployed/staging-verified/
 * production-released deploymentStatus additionally requires
 * publicationStatus=published (deployment cannot succeed before publication).
 * releaseStatus is restricted to the three currently-documented values
 * (validated-not-published, publication-blocked, deployment-blocked), none of
 * which themselves claim publication/deployment occurred — that direction of
 * the rule is enforced transitively via publicationStatus/deploymentStatus.
 */
describe('validateReleaseManifest — digest/release-state consistency matrix', () => {
  it('1. safe blocked state with the placeholder digest passes', () => {
    const m = build();
    expect(verify.validateReleaseManifest(m)).toEqual([]);
  });

  it('2. publicationStatus=published + placeholder digest fails', () => {
    const m = build() as Record<string, unknown>;
    m.publicationStatus = 'published';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /published manifest must carry a real sha256 image digest/,
    );
  });

  it('3a. deploymentStatus=deployed + placeholder digest fails', () => {
    const m = build() as Record<string, unknown>;
    m.deploymentStatus = 'deployed';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /deployed manifest must carry a real sha256 image digest|cannot be deployed/,
    );
  });

  it('3b. deploymentStatus=production-released + placeholder digest fails', () => {
    const m = build() as Record<string, unknown>;
    m.deploymentStatus = 'production-released';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /deployed manifest must carry a real sha256 image digest|cannot be deployed/,
    );
  });

  it('5. published + real digest passes when deploymentStatus is still deployment-blocked (valid intermediate state)', () => {
    const m = build() as { image: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    m.publicationStatus = 'published';
    m.image.digest = REAL_DIGEST;
    expect(verify.validateReleaseManifest(m)).toEqual([]);
  });

  it('6. deploymentStatus=deployed + real digest but publicationStatus still publication-blocked fails', () => {
    const m = build() as { image: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    m.deploymentStatus = 'deployed';
    m.image.digest = REAL_DIGEST;
    const problems = verify.validateReleaseManifest(m);
    expect(problems.join(' ')).toMatch(
      /deployment cannot claim success while publication remains blocked/,
    );
  });

  it('7. deploymentStatus=deployed + publicationStatus=published + real digest passes (fully consistent forward state)', () => {
    const m = build() as { image: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    m.publicationStatus = 'published';
    m.deploymentStatus = 'deployed';
    m.image.digest = REAL_DIGEST;
    expect(verify.validateReleaseManifest(m)).toEqual([]);
  });

  it('8. a malformed real digest fails', () => {
    const m = build() as { image: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    m.publicationStatus = 'published';
    m.image.digest = 'sha256:not-hex';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /must be the pending placeholder or a valid sha256/,
    );
  });

  it('9. an uppercase-hex digest fails (lowercase is required)', () => {
    const m = build() as { image: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    m.publicationStatus = 'published';
    m.image.digest = 'sha256:' + 'A'.repeat(64);
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /published manifest must carry a real sha256 image digest/,
    );
  });

  it('10. an unknown releaseStatus fails', () => {
    const m = build() as Record<string, unknown>;
    m.releaseStatus = 'totally-invented-status';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /releaseStatus must be one of/,
    );
  });

  it('11. an unknown publicationStatus fails', () => {
    const m = build() as Record<string, unknown>;
    m.publicationStatus = 'totally-invented-status';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /publicationStatus must be one of/,
    );
  });

  it('12. an unknown deploymentStatus fails', () => {
    const m = build() as Record<string, unknown>;
    m.deploymentStatus = 'totally-invented-status';
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /deploymentStatus must be one of/,
    );
  });

  it('13. a placeholder digest with any non-blocked publication or deployment status fails', () => {
    for (const mutate of [
      (m: Record<string, unknown>) => {
        m.publicationStatus = 'published';
      },
      (m: Record<string, unknown>) => {
        m.deploymentStatus = 'staging-verified';
      },
    ]) {
      const m = build() as Record<string, unknown>;
      mutate(m);
      expect(verify.validateReleaseManifest(m).length).toBeGreaterThan(0);
    }
  });

  it('14. a real digest with the explicitly blocked/not-published state fails (a real digest cannot exist before publication)', () => {
    const m = build() as { image: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    m.image.digest = REAL_DIGEST;
    expect(verify.validateReleaseManifest(m).join(' ')).toMatch(
      /publication-blocked manifest must keep the pending digest placeholder/,
    );
  });
});
