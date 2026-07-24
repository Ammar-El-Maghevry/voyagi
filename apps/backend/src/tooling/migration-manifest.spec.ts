import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Migration integrity-manifest guardrails. The library lives in root
 * `scripts/`; from `apps/backend` that is two levels up. Tests build disposable
 * migration directories so tampering can be simulated safely without touching
 * the real migrations.
 */
interface MigrationManifest {
  schemaVersion: string;
  algorithm: string;
  migrationCount: number;
  firstMigration: string | null;
  latestMigration: string | null;
  migrations: { id: string; file: string; path: string; sha256: string }[];
}
interface Lib {
  MigrationManifestError: new (m: string) => Error;
  MANIFEST_SCHEMA_VERSION: string;
  MANIFEST_ALGORITHM: string;
  computeManifest(
    dir: string,
    options?: Record<string, unknown>,
  ): MigrationManifest;
  diffAgainstManifest(
    manifest: MigrationManifest,
    dir: string,
    options?: Record<string, unknown>,
  ): string[];
  parseManifest(text: string): MigrationManifest;
  serializeManifest(m: MigrationManifest): string;
}

const REPO_ROOT = resolve(process.cwd(), '..', '..');
const LIB_PATH = join(REPO_ROOT, 'scripts', 'migration-manifest-lib.cjs');
const GENERATE_PATH = join(
  REPO_ROOT,
  'scripts',
  'generate-migration-manifest.cjs',
);
const VERIFY_PATH = join(REPO_ROOT, 'scripts', 'verify-migration-manifest.cjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const lib = require(LIB_PATH) as Lib;
interface GenerateModule {
  main(argv: string[]): number;
}
interface VerifyModule {
  main(argv: string[]): number;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const generateCli = require(GENERATE_PATH) as GenerateModule;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const verifyCli = require(VERIFY_PATH) as VerifyModule;

/** Create a disposable migrations dir with the given filename→content map. */
function makeDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'voyagi-mig-'));
  mkdirSync(join(dir, 'migrations'), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, 'migrations', name), content);
  }
  return join(dir, 'migrations');
}

const THREE = {
  '20260101000000_001_a.sql': 'create table a();',
  '20260101000100_002_b.sql': 'create table b();',
  '20260101000200_003_c.sql': 'create table c();',
};

const created: string[] = [];
function fixture(files: Record<string, string>): string {
  const dir = makeDir(files);
  created.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of created)
    rmSync(resolve(dir, '..'), { recursive: true, force: true });
});

describe('computeManifest', () => {
  it('produces deterministic SHA-256 checksums, relative paths, and counts', () => {
    const dir = fixture(THREE);
    const a = lib.computeManifest(dir);
    const b = lib.computeManifest(dir);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.algorithm).toBe('sha256');
    expect(a.migrationCount).toBe(3);
    expect(a.firstMigration).toBe('001');
    expect(a.latestMigration).toBe('003');
    for (const m of a.migrations) {
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.path.startsWith('supabase/migrations/')).toBe(true);
      expect(m.path).not.toMatch(/^\//); // never absolute
    }
  });

  it('does not embed a timestamp unless explicitly supplied', () => {
    const dir = fixture(THREE);
    expect(
      (lib.computeManifest(dir) as MigrationManifest & { generatedAt?: string })
        .generatedAt,
    ).toBeUndefined();
    const withTs = lib.computeManifest(dir, {
      generatedAt: '2026-07-24T00:00:00Z',
    }) as MigrationManifest & {
      generatedAt?: string;
    };
    expect(withTs.generatedAt).toBe('2026-07-24T00:00:00Z');
  });

  it('rejects a filename that violates the naming convention', () => {
    const dir = fixture({ 'not-a-migration.sql': 'x' });
    expect(() => lib.computeManifest(dir)).toThrow(/convention/);
  });

  it('rejects out-of-order / non-contiguous sequence numbers', () => {
    const dir = fixture({
      '20260101000000_001_a.sql': 'x',
      '20260101000100_003_c.sql': 'x',
    });
    expect(() => lib.computeManifest(dir)).toThrow(/out of order/);
  });

  it('rejects duplicate sequence identifiers', () => {
    const dir = fixture({
      '20260101000000_001_a.sql': 'x',
      '20260101000100_001_b.sql': 'x',
    });
    expect(() => lib.computeManifest(dir)).toThrow(/duplicate/);
  });

  it('fails closed when the migrations directory cannot be read', () => {
    expect(() => lib.computeManifest('/nonexistent/voyagi/migrations')).toThrow(
      /unable to read migrations directory/,
    );
  });
});

describe('diffAgainstManifest', () => {
  it('reports no problems for an unchanged directory', () => {
    const dir = fixture(THREE);
    const manifest = lib.computeManifest(dir);
    expect(lib.diffAgainstManifest(manifest, dir)).toEqual([]);
  });

  it('detects a modified migration (checksum change)', () => {
    const dir = fixture(THREE);
    const manifest = lib.computeManifest(dir);
    writeFileSync(
      join(dir, '20260101000100_002_b.sql'),
      'create table b_modified();',
    );
    expect(lib.diffAgainstManifest(manifest, dir).join(' ')).toMatch(
      /checksum changed/,
    );
  });

  it('detects a deleted migration', () => {
    const dir = fixture(THREE);
    const manifest = lib.computeManifest(dir);
    rmSync(join(dir, '20260101000200_003_c.sql'));
    const problems = lib.diffAgainstManifest(manifest, dir).join(' ');
    // A deleted last migration changes count/latest and surfaces as a problem.
    expect(problems).toMatch(
      /count mismatch|missing|latest migration mismatch/,
    );
  });

  it('detects an unexpected (added) migration', () => {
    const dir = fixture(THREE);
    const manifest = lib.computeManifest(dir);
    writeFileSync(join(dir, '20260101000300_004_d.sql'), 'create table d();');
    const problems = lib.diffAgainstManifest(manifest, dir).join(' ');
    expect(problems).toMatch(/unexpected \(added\)|count mismatch/);
  });

  it('fails closed (reports a problem) when recompute throws', () => {
    const dir = fixture(THREE);
    const manifest = lib.computeManifest(dir);
    // Point the diff at a non-existent directory.
    expect(
      lib.diffAgainstManifest(manifest, '/nonexistent/voyagi/migrations')
        .length,
    ).toBeGreaterThan(0);
  });
});

describe('parseManifest', () => {
  it('round-trips a serialized manifest', () => {
    const dir = fixture(THREE);
    const manifest = lib.computeManifest(dir);
    const parsed = lib.parseManifest(lib.serializeManifest(manifest));
    expect(parsed.migrationCount).toBe(3);
  });

  it('fails closed on malformed JSON and structurally-invalid manifests', () => {
    expect(() => lib.parseManifest('{not json')).toThrow(/valid JSON/);
    expect(() => lib.parseManifest('{"migrationCount":"x"}')).toThrow(
      /structurally invalid/,
    );
  });
});

describe('parseManifest — schema and structural validation', () => {
  const dir = fixture(THREE);
  const goodManifest = lib.computeManifest(dir) as MigrationManifest;

  function mutate(fn: (m: Record<string, unknown>) => void): string {
    const clone = JSON.parse(JSON.stringify(goodManifest)) as Record<
      string,
      unknown
    >;
    fn(clone);
    return JSON.stringify(clone);
  }

  it('accepts the exact supported schemaVersion and algorithm', () => {
    expect(() => lib.parseManifest(JSON.stringify(goodManifest))).not.toThrow();
    expect(goodManifest.schemaVersion).toBe(lib.MANIFEST_SCHEMA_VERSION);
    expect(goodManifest.algorithm).toBe(lib.MANIFEST_ALGORITHM);
  });

  it('rejects an unsupported schemaVersion', () => {
    expect(() =>
      lib.parseManifest(mutate((m) => (m.schemaVersion = '99.0.0'))),
    ).toThrow(/unsupported manifest schemaVersion/);
  });

  it('rejects a missing schemaVersion', () => {
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          delete m.schemaVersion;
        }),
      ),
    ).toThrow(/unsupported manifest schemaVersion/);
  });

  it('rejects an unsupported checksum algorithm', () => {
    expect(() =>
      lib.parseManifest(mutate((m) => (m.algorithm = 'md5'))),
    ).toThrow(/unsupported checksum algorithm/);
  });

  it('rejects a missing algorithm', () => {
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          delete m.algorithm;
        }),
      ),
    ).toThrow(/unsupported checksum algorithm/);
  });

  it('rejects a malformed (non-hex or wrong-length) checksum', () => {
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          (m.migrations as { sha256: string }[])[0].sha256 = 'not-a-checksum';
        }),
      ),
    ).toThrow(/sha256/);
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          (m.migrations as { sha256: string }[])[0].sha256 = 'A'.repeat(64);
        }),
      ),
    ).toThrow(/sha256/);
  });

  it('rejects a duplicate migration timestamp', () => {
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          (m.migrations as { timestamp: string }[])[1].timestamp = (
            m.migrations as { timestamp: string }[]
          )[0].timestamp;
        }),
      ),
    ).toThrow(/duplicate migration timestamp/);
  });

  it('rejects a duplicate migration filename', () => {
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          const migrations = m.migrations as {
            file: string;
            path: string;
          }[];
          migrations[1].file = migrations[0].file;
          migrations[1].path = migrations[0].path;
        }),
      ),
    ).toThrow(/duplicate migration/);
  });

  it('rejects an absolute path (POSIX or Windows)', () => {
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          (m.migrations as { path: string }[])[0].path = '/etc/passwd';
        }),
      ),
    ).toThrow(/path/);
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          (m.migrations as { path: string }[])[0].path =
            'C:\\secrets\\file.sql';
        }),
      ),
    ).toThrow(/path/);
  });

  it('rejects path traversal', () => {
    expect(() =>
      lib.parseManifest(
        mutate((m) => {
          (m.migrations as { path: string }[])[0].path =
            'supabase/migrations/../../etc/passwd';
        }),
      ),
    ).toThrow(/path/);
  });

  it('rejects a migrationCount / array-length mismatch', () => {
    expect(() =>
      lib.parseManifest(mutate((m) => (m.migrationCount = 99))),
    ).toThrow(/migrationCount/);
  });

  it('rejects a firstMigration/latestMigration inconsistency with the array', () => {
    expect(() =>
      lib.parseManifest(mutate((m) => (m.firstMigration = '002'))),
    ).toThrow(/firstMigration/);
    expect(() =>
      lib.parseManifest(mutate((m) => (m.latestMigration = '001'))),
    ).toThrow(/latestMigration/);
  });

  it('never exposes the raw manifest text in an error message', () => {
    const secretLookingText = '{"note":"super-secret-marker-value"';
    try {
      lib.parseManifest(secretLookingText);
      throw new Error('expected parseManifest to throw');
    } catch (error) {
      expect((error as Error).message).not.toContain(
        'super-secret-marker-value',
      );
    }
  });
});

describe('generate-migration-manifest / verify-migration-manifest CLI argument hardening', () => {
  it('generate-migration-manifest accepts zero args or exactly one --check', () => {
    expect(generateCli.main(['--check'])).toBe(0);
  });

  it('generate-migration-manifest rejects an unknown option', () => {
    expect(generateCli.main(['--unknown'])).not.toBe(0);
  });

  it('generate-migration-manifest rejects a duplicated --check', () => {
    expect(generateCli.main(['--check', '--check'])).not.toBe(0);
  });

  it('verify-migration-manifest accepts no arguments', () => {
    expect(verifyCli.main([])).toBe(0);
  });

  it('verify-migration-manifest rejects any supplied argument', () => {
    expect(verifyCli.main(['--anything'])).not.toBe(0);
    expect(verifyCli.main(['positional'])).not.toBe(0);
  });
});

describe('committed repository manifest', () => {
  it('matches the real migrations on disk', () => {
    const dir = join(REPO_ROOT, 'supabase', 'migrations');
    const manifest = lib.parseManifest(
      readFileSync(
        join(REPO_ROOT, 'supabase', 'migration-manifest.json'),
        'utf8',
      ),
    );
    expect(manifest.migrationCount).toBe(17);
    expect(lib.diffAgainstManifest(manifest, dir)).toEqual([]);
  });
});
