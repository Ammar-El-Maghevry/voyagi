#!/usr/bin/env node
// Generate the committed migration integrity manifest (Phase 18.2–18.3).
//
// Reads supabase/migrations, computes a deterministic SHA-256 manifest and
// writes it to supabase/migration-manifest.json. Offline and read-only with
// respect to the database — it never connects to Postgres or runs SQL.
//
// Usage:
//   node scripts/generate-migration-manifest.cjs           # write manifest
//   node scripts/generate-migration-manifest.cjs --check   # print, do not write

"use strict";

const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  computeManifest,
  serializeManifest,
  MigrationManifestError,
} = require("./migration-manifest-lib.cjs");

const REPO_ROOT = join(__dirname, "..");
const MIGRATIONS_DIR = join(REPO_ROOT, "supabase", "migrations");
const MANIFEST_PATH = join(REPO_ROOT, "supabase", "migration-manifest.json");

function main(argv) {
  const unknown = argv.filter((a) => a !== "--check");
  if (unknown.length > 0) {
    process.stderr.write(
      "migrations:manifest:generate: unknown option (only --check is supported).\n",
    );
    return 2;
  }
  const checkCount = argv.length - unknown.length;
  if (checkCount > 1) {
    process.stderr.write(
      "migrations:manifest:generate: --check must not be repeated.\n",
    );
    return 2;
  }
  const check = checkCount === 1;
  let manifest;
  try {
    manifest = computeManifest(MIGRATIONS_DIR);
  } catch (error) {
    if (error instanceof MigrationManifestError) {
      process.stderr.write(`migrations:manifest:generate: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
  const serialized = serializeManifest(manifest);
  if (check) {
    process.stdout.write(serialized);
    return 0;
  }
  writeFileSync(MANIFEST_PATH, serialized);
  process.stdout.write(
    `migrations:manifest:generate: wrote ${manifest.migrationCount} migration checksums to supabase/migration-manifest.json\n`,
  );
  return 0;
}

module.exports = { main, MANIFEST_PATH, MIGRATIONS_DIR };

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
