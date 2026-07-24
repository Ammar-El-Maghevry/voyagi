#!/usr/bin/env node
// Verify the on-disk migrations against the committed integrity manifest
// (Phase 18.2–18.3). Offline, read-only, fail-closed. Exit 0 only when the
// migrations exactly match supabase/migration-manifest.json; any modification,
// deletion, addition, duplication or reordering exits non-zero.
//
// Never connects to a database or executes SQL.
//
// Usage:  node scripts/verify-migration-manifest.cjs

"use strict";

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  parseManifest,
  diffAgainstManifest,
  MigrationManifestError,
} = require("./migration-manifest-lib.cjs");

const REPO_ROOT = join(__dirname, "..");
const MIGRATIONS_DIR = join(REPO_ROOT, "supabase", "migrations");
const MANIFEST_PATH = join(REPO_ROOT, "supabase", "migration-manifest.json");

function main(argv) {
  if (argv.length > 0) {
    process.stderr.write(
      "migrations:manifest:verify: this command accepts no arguments.\n",
    );
    return 2;
  }
  let manifest;
  try {
    manifest = parseManifest(readFileSync(MANIFEST_PATH, "utf8"));
  } catch (error) {
    const detail =
      error instanceof MigrationManifestError
        ? error.message
        : `unable to read manifest (${error.code ?? "error"})`;
    process.stderr.write(`migrations:manifest:verify: ${detail}\n`);
    return 2;
  }

  const problems = diffAgainstManifest(manifest, MIGRATIONS_DIR);
  if (problems.length === 0) {
    process.stdout.write(
      `migrations:manifest:verify: ${manifest.migrationCount} migrations match the manifest (001–${manifest.latestMigration}).\n`,
    );
    return 0;
  }
  process.stderr.write(
    `migrations:manifest:verify: ${problems.length} integrity problem(s):\n`,
  );
  for (const p of problems) process.stderr.write(`  - ${p}\n`);
  return 1;
}

module.exports = { main, MANIFEST_PATH, MIGRATIONS_DIR };

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
