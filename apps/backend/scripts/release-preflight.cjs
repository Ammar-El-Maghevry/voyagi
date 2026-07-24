#!/usr/bin/env node
// Provider-neutral release/migration preflight (Phase 18.2–18.3).
//
// A single fail-closed gate that a release pipeline runs BEFORE any publish or
// deploy. It validates everything that can be checked offline (release identity,
// manifest schema, migration integrity, immutable tags, rollback intent, health
// paths, production payment-mode safety) and explicitly classifies genuine
// external requirements (container registry, deployment adapter, backup
// automation, production approval) as BLOCKED when their configuration is
// absent.
//
// It NEVER connects to a database or registry, executes SQL, publishes or
// deploys, prints secrets, or requests credentials.
//
// Check outcomes:
//   PASS    — verified now.
//   FAIL    — a hard violation (invalid identity, tampered migration, unsafe
//             production payment mode). The release must not proceed.
//   BLOCKED — a real external requirement is not yet configured; publication or
//             deployment cannot proceed until a provider/credential/approval is
//             supplied. Not a defect — a documented gap.
//
// Exit codes: 0 = all PASS (no FAIL, no BLOCKED); 1 = at least one FAIL;
//             3 = no FAIL but at least one BLOCKED (fail closed).
//
// Usage:
//   node release-preflight.cjs --release-manifest <path> \
//     --migrations-manifest <path> --environment <staging|production> \
//     [--payments-mode disabled|test] [--registry-configured true] \
//     [--deployment-adapter <name>] [--backup-confirmed true] \
//     [--staging-verified true] [--approval-granted true] \
//     [--schema-change true]

'use strict';

const { readFileSync } = require('node:fs');
const { resolve, dirname, join } = require('node:path');
const {
  ReleaseInputError,
  assertEnvironment,
  assertFullSha,
  parseFlags,
} = require('./release-lib.cjs');
const { validateReleaseManifest } = require('./verify-release-manifest.cjs');
const {
  parseManifest: parseMigrationManifest,
  diffAgainstManifest,
} = require('../../../scripts/migration-manifest-lib.cjs');

const PASS = 'PASS';
const FAIL = 'FAIL';
const BLOCKED = 'BLOCKED';

// The CLI's exact documented option list — anything else is a hard error.
const ALLOWED_FLAGS = [
  'release-manifest',
  'migrations-manifest',
  'environment',
  'payments-mode',
  'registry-configured',
  'deployment-adapter',
  'backup-confirmed',
  'staging-verified',
  'approval-granted',
  'schema-change',
];

function truthy(flag) {
  return flag === 'true' || flag === '1' || flag === 'yes';
}

/**
 * Run all preflight checks. Pure with respect to its explicit `ctx`: the caller
 * resolves files/paths and passes parsed objects. Returns an ordered list of
 * { name, status, detail } and never throws for a normal invalid release — it
 * records a FAIL instead. Genuinely malformed programmer input still throws.
 */
function runPreflight(ctx) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });

  // 1. Release identity + environment.
  let environment;
  try {
    environment = assertEnvironment('environment', ctx.environment);
    add('environment', PASS, `target environment is ${environment}`);
  } catch (error) {
    add('environment', FAIL, error.message);
    environment = null;
  }

  const manifest = ctx.releaseManifest;
  const manifestProblems = validateReleaseManifest(manifest);
  if (manifestProblems.length === 0) {
    add(
      'release-manifest-schema',
      PASS,
      'release manifest is schema-valid and secret-free',
    );
  } else {
    add('release-manifest-schema', FAIL, manifestProblems.join('; '));
  }

  // 2. Release identity is a full SHA and matches the environment.
  try {
    assertFullSha('commitSha', manifest?.commitSha);
    add('release-sha', PASS, `immutable commit ${manifest.commitSha}`);
  } catch (error) {
    add('release-sha', FAIL, error.message);
  }
  if (
    environment &&
    manifest?.environment &&
    manifest.environment !== environment
  ) {
    add(
      'environment-consistency',
      FAIL,
      `manifest environment ${manifest.environment} != requested ${environment}`,
    );
  } else if (environment) {
    add(
      'environment-consistency',
      PASS,
      'manifest environment matches request',
    );
  }

  // 3. Immutable image tag; never latest.
  const tag = manifest?.image?.immutableTag;
  if (
    typeof tag === 'string' &&
    /^sha-[0-9a-f]{40}$/.test(tag) &&
    !/latest/i.test(tag)
  ) {
    add('immutable-image-tag', PASS, tag);
  } else {
    add(
      'immutable-image-tag',
      FAIL,
      'image.immutableTag must be sha-<40hex> and never latest',
    );
  }

  // 4. Migration integrity (checksums) + count + ordering.
  const migrationProblems = diffAgainstManifest(
    ctx.migrationManifest,
    ctx.migrationsDir,
  );
  if (migrationProblems.length === 0) {
    add(
      'migration-integrity',
      PASS,
      `${ctx.migrationManifest.migrationCount} migrations match checksums (001–${ctx.migrationManifest.latestMigration})`,
    );
  } else {
    add('migration-integrity', FAIL, migrationProblems.join('; '));
  }
  if (
    manifest?.migrations?.count === ctx.migrationManifest.migrationCount &&
    manifest?.migrations?.latest === ctx.migrationManifest.latestMigration
  ) {
    add(
      'migration-manifest-consistency',
      PASS,
      'release manifest agrees with migration manifest',
    );
  } else {
    add(
      'migration-manifest-consistency',
      FAIL,
      'release manifest migration count/latest disagree with migration manifest',
    );
  }

  // 5. Runtime versions present.
  if (manifest?.build?.nodeVersion && manifest?.build?.pnpmVersion) {
    add(
      'runtime-versions',
      PASS,
      `node ${manifest.build.nodeVersion}, pnpm ${manifest.build.pnpmVersion}`,
    );
  } else {
    add(
      'runtime-versions',
      FAIL,
      'build.nodeVersion and build.pnpmVersion are required',
    );
  }

  // 6. Health / readiness paths.
  if (manifest?.health?.liveness && manifest?.health?.readiness) {
    add(
      'health-paths',
      PASS,
      `${manifest.health.liveness} / ${manifest.health.readiness}`,
    );
  } else {
    add(
      'health-paths',
      FAIL,
      'health.liveness and health.readiness are required',
    );
  }

  // 7. Rollback candidate revision present (required for a real deploy).
  const rollback = manifest?.rollback?.rollbackCandidateRevision;
  if (typeof rollback === 'string' && /^[0-9a-f]{40}$/.test(rollback)) {
    add('rollback-revision', PASS, `rollback candidate ${rollback}`);
  } else {
    add(
      'rollback-revision',
      environment === 'production' ? FAIL : BLOCKED,
      'a full-SHA rollback candidate revision is required before deployment',
    );
  }

  // 8. Production payment mode must never be `test`.
  const paymentsMode =
    ctx.paymentsMode ?? (environment === 'production' ? 'disabled' : undefined);
  if (environment === 'production' && paymentsMode === 'test') {
    add(
      'production-payments-mode',
      FAIL,
      'production must not run the test payment provider',
    );
  } else if (environment === 'production') {
    add(
      'production-payments-mode',
      PASS,
      `payments mode is ${paymentsMode} (test provider forbidden in production)`,
    );
  } else {
    add(
      'production-payments-mode',
      PASS,
      'not production — no production payment restriction applies',
    );
  }

  // 9. Backup confirmation required before a schema change.
  if (ctx.schemaChange) {
    add(
      'backup-confirmation',
      ctx.backupConfirmed ? PASS : BLOCKED,
      ctx.backupConfirmed
        ? 'pre-migration backup confirmed'
        : 'a confirmed pre-migration backup is required before schema changes (needs a production database provider)',
    );
  } else {
    add(
      'backup-confirmation',
      PASS,
      'no schema change declared for this release',
    );
  }

  // 10. External requirements — BLOCKED until configured.
  add(
    'container-registry',
    ctx.registryConfigured ? PASS : BLOCKED,
    ctx.registryConfigured
      ? 'container registry configured'
      : 'no container registry selected — image publication is blocked',
  );
  add(
    'deployment-adapter',
    ctx.deploymentAdapter ? PASS : BLOCKED,
    ctx.deploymentAdapter
      ? `deployment adapter: ${ctx.deploymentAdapter}`
      : 'no deployment adapter implemented — deployment is blocked (no provider selected)',
  );

  // 11. Production-only approval gates.
  if (environment === 'production') {
    add(
      'staging-verified',
      ctx.stagingVerified ? PASS : BLOCKED,
      ctx.stagingVerified
        ? 'staging release verified'
        : 'staging verification is required before production',
    );
    add(
      'production-approval',
      ctx.approvalGranted ? PASS : BLOCKED,
      ctx.approvalGranted
        ? 'production approval granted'
        : 'production approval (required reviewers) is required',
    );
  }

  return checks;
}

function summarize(checks) {
  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const c of checks) counts[c.status] += 1;
  const exitCode = counts.FAIL > 0 ? 1 : counts.BLOCKED > 0 ? 3 : 0;
  return { counts, exitCode };
}

function usage() {
  return 'Usage: release-preflight.cjs --release-manifest <path> --migrations-manifest <path> --environment <staging|production> [--payments-mode disabled|test] [--registry-configured true] [--deployment-adapter <name>] [--backup-confirmed true] [--staging-verified true] [--approval-granted true] [--schema-change true]';
}

function main(argv) {
  let flags;
  try {
    flags = parseFlags(argv, ALLOWED_FLAGS);
  } catch (error) {
    process.stderr.write(`release:preflight: ${error.message}\n${usage()}\n`);
    return 2;
  }
  const releaseManifestPath = flags['release-manifest'];
  const migrationsManifestPath = flags['migrations-manifest'];
  if (!releaseManifestPath || !migrationsManifestPath || !flags.environment) {
    process.stderr.write(
      `release:preflight: --release-manifest, --migrations-manifest and --environment are required.\n${usage()}\n`,
    );
    return 2;
  }

  let releaseManifest;
  let migrationManifest;
  let migrationsDir;
  try {
    releaseManifest = JSON.parse(
      readFileSync(resolve(process.cwd(), releaseManifestPath), 'utf8'),
    );
    const mmPath = resolve(process.cwd(), migrationsManifestPath);
    migrationManifest = parseMigrationManifest(readFileSync(mmPath, 'utf8'));
    // Migrations live next to the manifest under supabase/.
    migrationsDir = join(dirname(mmPath), 'migrations');
  } catch (error) {
    process.stderr.write(
      `release:preflight: unable to read inputs (${error.code ?? error.message ?? 'error'}).\n`,
    );
    return 2;
  }

  let checks;
  try {
    checks = runPreflight({
      environment: flags.environment,
      releaseManifest,
      migrationManifest,
      migrationsDir,
      paymentsMode: flags['payments-mode'],
      registryConfigured: truthy(flags['registry-configured']),
      deploymentAdapter: flags['deployment-adapter'],
      backupConfirmed: truthy(flags['backup-confirmed']),
      stagingVerified: truthy(flags['staging-verified']),
      approvalGranted: truthy(flags['approval-granted']),
      schemaChange: truthy(flags['schema-change']),
    });
  } catch (error) {
    if (error instanceof ReleaseInputError) {
      process.stderr.write(`release:preflight: ${error.message}\n`);
      return 2;
    }
    throw error;
  }

  const { counts, exitCode } = summarize(checks);
  for (const c of checks) {
    process.stdout.write(`  [${c.status}] ${c.name}: ${c.detail}\n`);
  }
  process.stdout.write(
    `release:preflight: ${counts.PASS} pass, ${counts.FAIL} fail, ${counts.BLOCKED} blocked → ${
      exitCode === 0 ? 'READY' : exitCode === 1 ? 'FAILED' : 'BLOCKED'
    }\n`,
  );
  return exitCode;
}

module.exports = { runPreflight, summarize, PASS, FAIL, BLOCKED, main };

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
