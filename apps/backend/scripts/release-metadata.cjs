#!/usr/bin/env node
// Provider-neutral release-metadata generator (Phase 18.2–18.3).
//
// Turns EXPLICIT release inputs into deterministic, secret-free JSON describing
// an immutable release identity. It does not read the environment, touch the
// network, publish an image or deploy anything — it only computes the identity a
// future publish/deploy step would consume. Identical explicit inputs always
// yield byte-identical output.
//
// Release status is always `validated-not-published`: this tool computes intent,
// never performs a release.
//
// Usage:
//   node release-metadata.cjs \
//     --repository owner/repo --service voyagi-backend \
//     --sha <40-hex> --environment staging \
//     --build-timestamp 2026-07-24T00:00:00Z \
//     [--semantic-version v1.2.3] [--ci-run-id 123] [--source-url https://...]

'use strict';

const {
  SCHEMA_VERSION,
  ReleaseInputError,
  assertRepository,
  assertServiceName,
  assertFullSha,
  shortSha,
  assertEnvironment,
  assertIsoTimestamp,
  normalizeSemanticVersion,
  assertSafeScalar,
  immutableShaTag,
  parseFlags,
  assertSafeUrl,
} = require('./release-lib.cjs');

const RELEASE_STATUS = 'validated-not-published';

// The CLI's exact documented option list — anything else is a hard error.
const ALLOWED_FLAGS = [
  'repository',
  'service',
  'sha',
  'environment',
  'build-timestamp',
  'semantic-version',
  'ci-run-id',
  'source-url',
];

/**
 * Build the deterministic release-metadata object from an explicit input map.
 * Pure: no I/O. Throws ReleaseInputError on any invalid input.
 */
function buildReleaseMetadata(input) {
  const repository = assertRepository('repository', input.repository);
  const service = assertServiceName('service', input.service);
  const commitSha = assertFullSha('sha', input.sha);
  const environment = assertEnvironment('environment', input.environment);
  const buildTimestamp = assertIsoTimestamp(
    'build-timestamp',
    input.buildTimestamp,
  );
  const semanticVersionTag = normalizeSemanticVersion(
    'semantic-version',
    input.semanticVersion,
  );

  const ciRunId =
    input.ciRunId === undefined || input.ciRunId === ''
      ? null
      : assertSafeScalar('ci-run-id', String(input.ciRunId));

  let source = null;
  if (input.sourceUrl !== undefined && input.sourceUrl !== '') {
    // Real WHATWG URL validation — never a prefix/regex check. Rejects
    // non-https schemes, protocol-relative URLs, embedded credentials,
    // malformed hosts and control characters (see release-lib.cjs).
    assertSafeUrl('source-url', input.sourceUrl, { protocols: ['https:'] });
    source = input.sourceUrl;
  }

  const short = shortSha(commitSha);

  return {
    schemaVersion: SCHEMA_VERSION,
    service,
    repository,
    commitSha,
    shortSha: short,
    environment,
    immutableImageTag: immutableShaTag(commitSha),
    semanticVersionTag,
    ociRevision: commitSha,
    labels: {
      'org.opencontainers.image.revision': commitSha,
      'org.opencontainers.image.version': semanticVersionTag ?? `sha-${short}`,
    },
    buildTimestamp,
    source,
    ci: { runId: ciRunId },
    releaseStatus: RELEASE_STATUS,
  };
}

function usage() {
  return [
    'Usage: release-metadata.cjs --repository <owner/repo> --service <name>',
    '  --sha <40-hex> --environment <staging|production>',
    '  --build-timestamp <ISO-8601 UTC>',
    '  [--semantic-version <vX.Y.Z>] [--ci-run-id <id>] [--source-url <https url>]',
  ].join('\n');
}

function main(argv) {
  let flags;
  try {
    flags = parseFlags(argv, ALLOWED_FLAGS);
  } catch (error) {
    process.stderr.write(`release-metadata: ${error.message}\n${usage()}\n`);
    return 2;
  }
  try {
    const metadata = buildReleaseMetadata({
      repository: flags.repository,
      service: flags.service,
      sha: flags.sha,
      environment: flags.environment,
      buildTimestamp: flags['build-timestamp'],
      semanticVersion: flags['semantic-version'],
      ciRunId: flags['ci-run-id'],
      sourceUrl: flags['source-url'],
    });
    process.stdout.write(`${JSON.stringify(metadata, null, 2)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ReleaseInputError) {
      process.stderr.write(`release-metadata: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

module.exports = { buildReleaseMetadata, RELEASE_STATUS, main };

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
