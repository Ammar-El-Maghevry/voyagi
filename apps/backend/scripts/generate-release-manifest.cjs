#!/usr/bin/env node
// Generate a provider-neutral release manifest (Phase 18.2–18.3).
//
// A release manifest is the single, deterministic, secret-free record a future
// publish/deploy pipeline would consume. It binds an immutable commit SHA and
// immutable image tag to the migration set, runtime versions, health endpoints
// and rollback intent. It contains PLACEHOLDERS for provider-specific values
// (image repository, image digest) that only become concrete once a registry is
// selected — until then the manifest's statuses are explicitly:
//   - publicationStatus:  publication-blocked
//   - deploymentStatus:   deployment-blocked
//   - releaseStatus:      validated-not-published
//
// It never claims "published", "deployed", "staging-verified" or
// "production-released" and never embeds secrets, tokens or connection strings.
//
// Usage:
//   node generate-release-manifest.cjs --repository owner/repo --service name \
//     --sha <40-hex> --environment staging --build-timestamp <ISO> \
//     --migrations-manifest ../../supabase/migration-manifest.json \
//     [--semantic-version vX.Y.Z] [--ci-run-id 123] [--source-url https://...] \
//     [--previous-revision <40-hex>] [--rollback-revision <40-hex>] \
//     [--node-version 22.13.0] [--pnpm-version 11.9.0] \
//     [--image-repository <placeholder>]

'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const {
  SCHEMA_VERSION,
  ReleaseInputError,
  assertFullSha,
  parseFlags,
  assertSafeScalar,
} = require('./release-lib.cjs');
const { buildReleaseMetadata } = require('./release-metadata.cjs');
const {
  validateReleaseManifest,
  IMAGE_REPOSITORY_PLACEHOLDER,
  IMAGE_DIGEST_PLACEHOLDER,
} = require('./verify-release-manifest.cjs');

const HEALTH_LIVENESS_PATH = '/api/v1/health/live';
const HEALTH_READINESS_PATH = '/api/v1/health/ready';

// The CLI's exact documented option list — anything else is a hard error.
const ALLOWED_FLAGS = [
  'repository',
  'service',
  'sha',
  'environment',
  'build-timestamp',
  'migrations-manifest',
  'semantic-version',
  'ci-run-id',
  'source-url',
  'previous-revision',
  'rollback-revision',
  'node-version',
  'pnpm-version',
  'image-repository',
];

/**
 * Build the release manifest object from explicit inputs plus the already-parsed
 * migration manifest. Pure (no I/O). Throws ReleaseInputError on invalid input.
 */
function buildReleaseManifest(input, migrationManifest) {
  const metadata = buildReleaseMetadata(input);

  if (
    typeof migrationManifest !== 'object' ||
    migrationManifest === null ||
    !Array.isArray(migrationManifest.migrations)
  ) {
    throw new ReleaseInputError('migration manifest is missing or invalid.');
  }

  const previousRevision =
    input.previousRevision === undefined || input.previousRevision === ''
      ? null
      : assertFullSha('previous-revision', input.previousRevision);
  const rollbackRevision =
    input.rollbackRevision === undefined || input.rollbackRevision === ''
      ? null
      : assertFullSha('rollback-revision', input.rollbackRevision);

  const nodeVersion = assertSafeScalar(
    'node-version',
    input.nodeVersion ?? '22.13.0',
  );
  const pnpmVersion = assertSafeScalar(
    'pnpm-version',
    input.pnpmVersion ?? '11.9.0',
  );

  const imageRepository =
    input.imageRepository === undefined || input.imageRepository === ''
      ? IMAGE_REPOSITORY_PLACEHOLDER
      : assertSafeScalar('image-repository', input.imageRepository);

  const migrationIds = migrationManifest.migrations.map((m) => m.id);

  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    kind: 'voyagi.release-manifest',
    releaseStatus: metadata.releaseStatus,
    publicationStatus: 'publication-blocked',
    deploymentStatus: 'deployment-blocked',
    service: metadata.service,
    repository: metadata.repository,
    environment: metadata.environment,
    commitSha: metadata.commitSha,
    shortSha: metadata.shortSha,
    image: {
      repository: imageRepository,
      immutableTag: metadata.immutableImageTag,
      semanticVersionTag: metadata.semanticVersionTag,
      // The digest is the FINAL deployment identity — unknown until a registry
      // publishes the image. A placeholder keeps the schema stable.
      digest: IMAGE_DIGEST_PLACEHOLDER,
    },
    build: {
      timestamp: metadata.buildTimestamp,
      nodeVersion,
      pnpmVersion,
    },
    migrations: {
      algorithm: migrationManifest.algorithm ?? 'sha256',
      count: migrationManifest.migrationCount,
      first: migrationManifest.firstMigration,
      latest: migrationManifest.latestMigration,
      ids: migrationIds,
      // Reference (not a copy) — the migration manifest is the source of truth.
      manifestPath: 'supabase/migration-manifest.json',
    },
    health: {
      liveness: HEALTH_LIVENESS_PATH,
      readiness: HEALTH_READINESS_PATH,
    },
    rollback: {
      previousRevision,
      rollbackCandidateRevision: rollbackRevision,
    },
    databaseCompatibility:
      'forward-only; application revision must be compatible with the migration set at deploy time (expand-and-contract).',
    provenance: {
      revision: metadata.commitSha,
      source: metadata.source,
      ciRunId: metadata.ci.runId,
    },
    approval: {
      required: metadata.environment === 'production',
      // Recorded by the deploy pipeline; never fabricated here.
      approvedBy: null,
      approvedAt: null,
    },
  };

  // Self-check: the generated manifest must pass the verifier's schema/secret
  // rules. Fails closed if we ever produce a non-conforming manifest.
  const problems = validateReleaseManifest(manifest);
  if (problems.length > 0) {
    throw new ReleaseInputError(
      `generated manifest failed self-validation: ${problems[0]}`,
    );
  }
  return manifest;
}

function usage() {
  return 'Usage: generate-release-manifest.cjs --repository <owner/repo> --service <name> --sha <40-hex> --environment <staging|production> --build-timestamp <ISO> --migrations-manifest <path> [options]';
}

function main(argv) {
  let flags;
  try {
    flags = parseFlags(argv, ALLOWED_FLAGS);
  } catch (error) {
    process.stderr.write(
      `release:manifest:generate: ${error.message}\n${usage()}\n`,
    );
    return 2;
  }
  const manifestPath = flags['migrations-manifest'];
  if (!manifestPath) {
    process.stderr.write(
      `release:manifest:generate: --migrations-manifest is required.\n`,
    );
    return 2;
  }
  let migrationManifest;
  try {
    migrationManifest = JSON.parse(
      readFileSync(resolve(process.cwd(), manifestPath), 'utf8'),
    );
  } catch (error) {
    process.stderr.write(
      `release:manifest:generate: unable to read migration manifest (${error.code ?? 'error'}).\n`,
    );
    return 2;
  }
  try {
    const manifest = buildReleaseManifest(
      {
        repository: flags.repository,
        service: flags.service,
        sha: flags.sha,
        environment: flags.environment,
        buildTimestamp: flags['build-timestamp'],
        semanticVersion: flags['semantic-version'],
        ciRunId: flags['ci-run-id'],
        sourceUrl: flags['source-url'],
        previousRevision: flags['previous-revision'],
        rollbackRevision: flags['rollback-revision'],
        nodeVersion: flags['node-version'],
        pnpmVersion: flags['pnpm-version'],
        imageRepository: flags['image-repository'],
      },
      migrationManifest,
    );
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ReleaseInputError) {
      process.stderr.write(`release:manifest:generate: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

module.exports = {
  buildReleaseManifest,
  HEALTH_LIVENESS_PATH,
  HEALTH_READINESS_PATH,
  main,
};

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
