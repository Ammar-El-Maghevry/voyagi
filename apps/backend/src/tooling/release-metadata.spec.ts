import { resolve } from 'node:path';

/**
 * Release-metadata and shared-validator guardrails. The tooling lives in
 * CommonJS under `apps/backend/scripts/`; load it via a computed `require` path
 * (non-literal, so TypeScript does no resolution on the untyped `.cjs`).
 * `process.cwd()` is `apps/backend` under `pnpm test`.
 */
interface ReleaseLib {
  ReleaseInputError: new (m: string) => Error;
  assertFullSha(field: string, v: unknown): string;
  shortSha(v: string): string;
  assertEnvironment(field: string, v: unknown): string;
  assertRepository(field: string, v: unknown): string;
  assertServiceName(field: string, v: unknown): string;
  normalizeSemanticVersion(field: string, v: unknown): string | null;
  assertIsoTimestamp(field: string, v: unknown): string;
  assertImmutableTag(field: string, v: unknown): string;
  assertSafeScalar(field: string, v: unknown): string;
  assertSafeUrl(
    field: string,
    v: unknown,
    options?: Record<string, unknown>,
  ): URL;
  immutableShaTag(v: string): string;
  parseFlags(argv: string[], allowedKeys: string[]): Record<string, string>;
}

interface ReleaseMetadataModule {
  buildReleaseMetadata(input: Record<string, unknown>): {
    commitSha: string;
    shortSha: string;
    immutableImageTag: string;
    environment: string;
    releaseStatus: string;
    semanticVersionTag: string | null;
    [k: string]: unknown;
  };
  RELEASE_STATUS: string;
  main(argv: string[]): number;
}

const LIB_PATH = resolve(process.cwd(), 'scripts/release-lib.cjs');
const META_PATH = resolve(process.cwd(), 'scripts/release-metadata.cjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const lib = require(LIB_PATH) as ReleaseLib;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const meta = require(META_PATH) as ReleaseMetadataModule;

const SHA = 'b2e6ea61ea267bdf8261e5c852c3a9b52443d81f';
const baseInput = {
  repository: 'Ammar-El-Maghevry/voyagi',
  service: 'voyagi-backend',
  sha: SHA,
  environment: 'staging',
  buildTimestamp: '2026-07-24T00:00:00Z',
};

describe('release-lib validators', () => {
  it('accepts a full 40-hex SHA and rejects abbreviated SHAs and branch names', () => {
    expect(lib.assertFullSha('sha', SHA)).toBe(SHA);
    expect(() => lib.assertFullSha('sha', SHA.slice(0, 12))).toThrow(/full 40/);
    expect(() => lib.assertFullSha('sha', 'main')).toThrow(/full 40/);
    expect(() => lib.assertFullSha('sha', SHA.toUpperCase())).toThrow(
      /full 40/,
    );
  });

  it('derives a 12-char short SHA', () => {
    expect(lib.shortSha(SHA)).toBe('b2e6ea61ea26');
  });

  it('accepts staging and production only', () => {
    expect(lib.assertEnvironment('env', 'staging')).toBe('staging');
    expect(lib.assertEnvironment('env', 'production')).toBe('production');
    expect(() => lib.assertEnvironment('env', 'dev')).toThrow();
    expect(() => lib.assertEnvironment('env', 'prod')).toThrow();
  });

  it('rejects control characters and newlines', () => {
    expect(() => lib.assertSafeScalar('x', 'a\nb')).toThrow(
      /control|whitespace/,
    );
    expect(() => lib.assertSafeScalar('x', 'a\u0000b')).toThrow();
    expect(() => lib.assertSafeScalar('x', 'a\tb')).toThrow();
  });

  it('rejects shell metacharacters in safe scalars', () => {
    for (const bad of [
      'a;b',
      'a|b',
      'a&b',
      'a$b',
      'a`b',
      'a(b)',
      'a>b',
      'a b',
      "a'b",
      'a"b',
      'a\\b',
    ]) {
      expect(() => lib.assertSafeScalar('x', bad)).toThrow();
    }
    // Safe URL/tag characters remain valid.
    expect(
      lib.assertSafeScalar('x', 'https://github.com/o/r/runs/1'),
    ).toBeTruthy();
    expect(lib.assertSafeScalar('x', 'sha-' + SHA)).toBeTruthy();
  });

  it('rejects malformed repository names and absolute paths', () => {
    expect(lib.assertRepository('r', 'owner/repo')).toBe('owner/repo');
    expect(() => lib.assertRepository('r', '/etc/passwd')).toThrow();
    expect(() => lib.assertRepository('r', 'owner')).toThrow();
    expect(() => lib.assertRepository('r', 'owner/repo/extra')).toThrow();
    expect(() => lib.assertRepository('r', 'owner/re;po')).toThrow();
  });

  it('normalises semantic versions and always rejects latest', () => {
    expect(lib.normalizeSemanticVersion('v', '1.2.3')).toBe('v1.2.3');
    expect(lib.normalizeSemanticVersion('v', 'v1.2.3-rc.1')).toBe(
      'v1.2.3-rc.1',
    );
    expect(lib.normalizeSemanticVersion('v', undefined)).toBeNull();
    expect(() => lib.normalizeSemanticVersion('v', 'latest')).toThrow(
      /latest/i,
    );
    expect(() => lib.normalizeSemanticVersion('v', 'LATEST')).toThrow(
      /latest/i,
    );
    expect(() => lib.normalizeSemanticVersion('v', 'notsemver')).toThrow();
  });

  it('enforces immutable tags and rejects latest tags', () => {
    expect(lib.assertImmutableTag('t', 'sha-' + SHA)).toBeTruthy();
    expect(lib.assertImmutableTag('t', 'v1.2.3')).toBeTruthy();
    expect(() => lib.assertImmutableTag('t', 'latest')).toThrow(/latest/i);
    expect(() => lib.assertImmutableTag('t', 'img:latest')).toThrow(/latest/i);
    expect(() => lib.assertImmutableTag('t', 'v1-latest')).toThrow(/latest/i);
  });

  it('validates ISO-8601 UTC timestamps', () => {
    expect(lib.assertIsoTimestamp('t', '2026-07-24T00:00:00Z')).toBeTruthy();
    expect(() => lib.assertIsoTimestamp('t', '2026-07-24')).toThrow();
    expect(() => lib.assertIsoTimestamp('t', 'not-a-date')).toThrow();
  });

  it('parses --key value and --key=value strictly against an explicit allowlist', () => {
    expect(lib.parseFlags(['--a', 'b', '--c=d'], ['a', 'c'])).toEqual({
      a: 'b',
      c: 'd',
    });
    expect(() => lib.parseFlags(['--a', '--b'], ['a', 'b'])).toThrow(
      /Missing value/,
    );
    expect(() => lib.parseFlags(['positional'], ['a'])).toThrow(/Unexpected/);
  });

  it('requires an explicit non-empty allowedKeys array', () => {
    expect(() => lib.parseFlags(['--a', 'b'], [])).toThrow(/allowedKeys/);
    expect(() =>
      (lib.parseFlags as (a: string[]) => unknown)(['--a', 'b']),
    ).toThrow(/allowedKeys/);
  });

  it('rejects an unknown flag rather than silently ignoring it', () => {
    expect(() => lib.parseFlags(['--a', 'b', '--z', 'q'], ['a'])).toThrow(
      /Unknown option: --z/,
    );
  });

  it('rejects a duplicate flag rather than last-value-wins, in any syntax combination', () => {
    expect(() => lib.parseFlags(['--a', 'b', '--a', 'c'], ['a'])).toThrow(
      /Duplicate option: --a/,
    );
    expect(() => lib.parseFlags(['--a=b', '--a=c'], ['a'])).toThrow(
      /Duplicate option: --a/,
    );
    // Mixed syntax: `--a value` then `--a=value` for the same key.
    expect(() => lib.parseFlags(['--a', 'b', '--a=c'], ['a'])).toThrow(
      /Duplicate option: --a/,
    );
    expect(() => lib.parseFlags(['--a=b', '--a', 'c'], ['a'])).toThrow(
      /Duplicate option: --a/,
    );
  });

  it('rejects an empty flag name', () => {
    expect(() => lib.parseFlags(['--=value'], ['a'])).toThrow(
      /Empty flag name/,
    );
  });

  it('rejects an empty value in both --key= and --key "" forms', () => {
    expect(() => lib.parseFlags(['--a='], ['a'])).toThrow(/Empty value/);
    expect(() => lib.parseFlags(['--a', ''], ['a'])).toThrow(/Empty value/);
  });

  it('never echoes the supplied value in a parser error', () => {
    const secretLookingValue = 'super-secret-token-value';
    try {
      lib.parseFlags(['--z', secretLookingValue], ['a']);
      throw new Error('expected parseFlags to throw');
    } catch (error) {
      expect((error as Error).message).not.toContain(secretLookingValue);
    }
  });

  it('does not consume another --flag as a value', () => {
    expect(() => lib.parseFlags(['--a', '--b'], ['a', 'b'])).toThrow(
      /Missing value for --a/,
    );
  });

  it('validates a URL with the real WHATWG parser, not a prefix check', () => {
    expect(lib.assertSafeUrl('u', 'https://github.com/o/r').href).toBe(
      'https://github.com/o/r',
    );
    for (const bad of [
      'https://user:pass@example.com/path',
      'https://user@example.com/path',
      'https:// evil host/path',
      '//example.com/path',
      'http://example.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/plain,hi',
      'https://example.com/\r\n',
      'https://example.com/\x00x',
      'https://exa\tmple.com/',
    ]) {
      expect(() => lib.assertSafeUrl('u', bad)).toThrow();
    }
  });

  it('assertSafeUrl never echoes the rejected value', () => {
    const secretUrl = 'https://user:hunter2@example.com/path';
    try {
      lib.assertSafeUrl('u', secretUrl);
      throw new Error('expected assertSafeUrl to throw');
    } catch (error) {
      expect((error as Error).message).not.toContain('hunter2');
    }
  });
});

describe('buildReleaseMetadata', () => {
  it('produces deterministic output for identical inputs', () => {
    const a = JSON.stringify(meta.buildReleaseMetadata(baseInput));
    const b = JSON.stringify(meta.buildReleaseMetadata(baseInput));
    expect(a).toBe(b);
  });

  it('sets immutable identity fields and validated-not-published status', () => {
    const m = meta.buildReleaseMetadata(baseInput);
    expect(m.commitSha).toBe(SHA);
    expect(m.shortSha).toBe('b2e6ea61ea26');
    expect(m.immutableImageTag).toBe('sha-' + SHA);
    expect(m.releaseStatus).toBe('validated-not-published');
    expect(meta.RELEASE_STATUS).toBe('validated-not-published');
  });

  it('never emits a latest tag anywhere', () => {
    const m = meta.buildReleaseMetadata({
      ...baseInput,
      semanticVersion: 'v1.0.0',
    });
    expect(JSON.stringify(m).toLowerCase()).not.toContain('latest');
  });

  it('rejects abbreviated SHA, bad environment, and shell-injection inputs', () => {
    expect(() =>
      meta.buildReleaseMetadata({ ...baseInput, sha: 'abc123' }),
    ).toThrow();
    expect(() =>
      meta.buildReleaseMetadata({ ...baseInput, environment: 'dev' }),
    ).toThrow();
    expect(() =>
      meta.buildReleaseMetadata({ ...baseInput, service: 'a;rm -rf' }),
    ).toThrow();
    expect(() =>
      meta.buildReleaseMetadata({ ...baseInput, repository: 'o/r$(x)' }),
    ).toThrow();
  });

  it('validates source-url with the real URL parser, preserving valid HTTPS URLs', () => {
    expect(() =>
      meta.buildReleaseMetadata({ ...baseInput, sourceUrl: 'http://insecure' }),
    ).toThrow();
    expect(
      meta.buildReleaseMetadata({
        ...baseInput,
        sourceUrl: 'https://github.com/o/r',
      }).source,
    ).toBe('https://github.com/o/r');
    // A real GitHub Actions run URL (as the release workflow supplies it).
    expect(
      meta.buildReleaseMetadata({
        ...baseInput,
        sourceUrl: 'https://github.com/o/r/actions/runs/123456',
      }).source,
    ).toBe('https://github.com/o/r/actions/runs/123456');
  });

  it('rejects every explicit unsafe source-url negative case', () => {
    const badUrls = [
      'https://user:pass@example.com/path',
      'https://user@example.com/path',
      'https:// evil host/path',
      '//example.com/path',
      'http://example.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://example.com/\r\n',
      'https://example.com/\x00x',
    ];
    for (const sourceUrl of badUrls) {
      expect(() =>
        meta.buildReleaseMetadata({ ...baseInput, sourceUrl }),
      ).toThrow();
    }
  });

  it('rejects an unknown or duplicate CLI flag rather than accepting it silently', () => {
    const args = [
      '--repository',
      'o/r',
      '--service',
      'svc',
      '--sha',
      SHA,
      '--environment',
      'staging',
      '--build-timestamp',
      '2026-07-24T00:00:00Z',
    ];
    expect(meta.main(args)).toBe(0);
    expect(meta.main([...args, '--totally-unknown-flag', 'x'])).not.toBe(0);
    expect(meta.main([...args, '--repository', 'other/repo'])).not.toBe(0);
  });

  it('CLI main() exits non-zero on invalid input and zero on valid input', () => {
    expect(
      meta.main([
        '--repository',
        'o/r',
        '--service',
        'svc',
        '--sha',
        SHA,
        '--environment',
        'staging',
        '--build-timestamp',
        '2026-07-24T00:00:00Z',
      ]),
    ).toBe(0);
    expect(meta.main(['--repository', 'o/r', '--sha', 'bad'])).not.toBe(0);
  });
});
