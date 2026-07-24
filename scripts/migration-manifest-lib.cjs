#!/usr/bin/env node
// Deterministic SHA-256 integrity model for the Voyagi database migrations
// (Phase 18.2–18.3). Pure, offline, read-only: it hashes the migration SQL files
// on disk and compares them against a committed manifest. It NEVER connects to a
// database, executes SQL, or modifies a migration. It fails closed on any
// filesystem, read or hashing error.
//
// The migration set is append-only and immutable (migrations 001–017). This
// library is the machine-checkable guardrail behind that policy: a modified,
// deleted, duplicated, reordered or unexpectedly-added migration is detected by
// comparing recomputed checksums and identifiers against the manifest.

"use strict";

const { createHash } = require("node:crypto");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");

const MANIFEST_SCHEMA_VERSION = "1.0.0";
const MANIFEST_ALGORITHM = "sha256";
// timestamp(14) _ sequence(3) _ snake_name .sql
const MIGRATION_NAME = /^(\d{14})_(\d{3})_[a-z0-9_]+\.sql$/;
const MIGRATION_ID = /^\d{3}$/;
const MIGRATION_TIMESTAMP = /^\d{14}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
// Windows drive-letter prefix (e.g. "C:\" or "C:/"), checked in addition to a
// leading "/", since the repository path convention is POSIX-only.
const WINDOWS_ABSOLUTE_PATH = /^[A-Za-z]:[\\/]/;

/** Raised for any manifest integrity failure. Message is safe to print. */
class MigrationManifestError extends Error {
  constructor(message) {
    super(message);
    this.name = "MigrationManifestError";
  }
}

/**
 * List migration SQL filenames in deterministic (sorted) order. Fails closed:
 * a read error on the directory throws rather than yielding a partial list.
 */
function listMigrationFiles(migrationsDir, readdir = readdirSync) {
  let entries;
  try {
    entries = readdir(migrationsDir);
  } catch (error) {
    throw new MigrationManifestError(
      `unable to read migrations directory (${error.code ?? "error"}).`,
    );
  }
  return entries.filter((f) => f.endsWith(".sql")).sort();
}

/** SHA-256 hex digest of a file's exact bytes. Fails closed on read error. */
function hashFile(path, readFile = readFileSync) {
  let bytes;
  try {
    bytes = readFile(path);
  } catch (error) {
    throw new MigrationManifestError(
      `unable to read migration file (${error.code ?? "error"}).`,
    );
  }
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Compute the manifest object from the migrations on disk. Detects duplicate
 * sequence identifiers and filenames that violate the naming convention. Does
 * not embed a timestamp unless one is explicitly supplied (kept deterministic).
 */
function computeManifest(migrationsDir, options = {}) {
  const readdir = options.readdir ?? readdirSync;
  const readFile = options.readFile ?? readFileSync;
  const files = listMigrationFiles(migrationsDir, readdir);

  const seenSeq = new Set();
  const migrations = files.map((file) => {
    const match = MIGRATION_NAME.exec(file);
    if (!match) {
      throw new MigrationManifestError(
        `migration filename does not match the timestamp_sequence_name convention: ${file}`,
      );
    }
    const [, timestamp, sequence] = match;
    if (seenSeq.has(sequence)) {
      throw new MigrationManifestError(
        `duplicate migration sequence identifier: ${sequence}`,
      );
    }
    seenSeq.add(sequence);
    return {
      id: sequence,
      timestamp,
      file,
      // Relative path only — never an absolute local path.
      path: `supabase/migrations/${file}`,
      sha256: hashFile(join(migrationsDir, file), readFile),
    };
  });

  // Sequence numbers must be a contiguous 001..N run in file order.
  migrations.forEach((m, i) => {
    const expected = String(i + 1).padStart(3, "0");
    if (m.id !== expected) {
      throw new MigrationManifestError(
        `migration sequence out of order: expected ${expected}, found ${m.id} (${m.file}).`,
      );
    }
  });

  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    algorithm: "sha256",
    migrationCount: migrations.length,
    firstMigration: migrations[0]?.id ?? null,
    latestMigration: migrations[migrations.length - 1]?.id ?? null,
    migrations,
  };
  if (options.generatedAt !== undefined) {
    manifest.generatedAt = options.generatedAt;
  }
  return manifest;
}

/**
 * Verify the on-disk migrations against a committed manifest. Returns a list of
 * human-readable problem strings (empty means valid). Categories detected:
 * count mismatch, first/latest mismatch, modified checksum, deleted migration,
 * unexpected (added) migration, duplicate id, naming/order anomaly.
 */
function diffAgainstManifest(manifest, migrationsDir, options = {}) {
  const problems = [];

  let actual;
  try {
    actual = computeManifest(migrationsDir, {
      readdir: options.readdir,
      readFile: options.readFile,
    });
  } catch (error) {
    // Fail closed: any structural/read/hash failure is itself a problem.
    return [error.message];
  }

  if (actual.migrationCount !== manifest.migrationCount) {
    problems.push(
      `migration count mismatch: manifest expects ${manifest.migrationCount}, found ${actual.migrationCount}.`,
    );
  }
  if (actual.firstMigration !== manifest.firstMigration) {
    problems.push(
      `first migration mismatch: manifest expects ${manifest.firstMigration}, found ${actual.firstMigration}.`,
    );
  }
  if (actual.latestMigration !== manifest.latestMigration) {
    problems.push(
      `latest migration mismatch: manifest expects ${manifest.latestMigration}, found ${actual.latestMigration}.`,
    );
  }

  const expectedById = new Map(manifest.migrations.map((m) => [m.id, m]));
  const actualById = new Map(actual.migrations.map((m) => [m.id, m]));

  for (const [id, expected] of expectedById) {
    const found = actualById.get(id);
    if (!found) {
      problems.push(`missing (deleted) migration ${id}: ${expected.file}.`);
      continue;
    }
    if (found.file !== expected.file) {
      problems.push(
        `migration ${id} renamed: manifest ${expected.file}, found ${found.file}.`,
      );
    }
    if (found.sha256 !== expected.sha256) {
      problems.push(
        `migration ${id} (${expected.file}) checksum changed — migrations are immutable and must not be edited.`,
      );
    }
  }
  for (const [id, found] of actualById) {
    if (!expectedById.has(id)) {
      problems.push(`unexpected (added) migration ${id}: ${found.file}.`);
    }
  }

  return problems;
}

/**
 * Parse and strictly validate a manifest JSON string, failing closed on any
 * malformed, unsupported or inconsistent structure. Never echoes the raw
 * input text in an error message — only static, field-scoped descriptions.
 *
 * Validates: exact supported schemaVersion/algorithm (no silent
 * version/algorithm downgrade); migrationCount is a non-negative integer
 * matching the migrations array length; firstMigration/latestMigration are
 * three-digit ids that agree with the array (or both null iff the count is
 * zero); every entry has a well-formed id/timestamp/filename/relative path/
 * lowercase 64-hex sha256; and there are no duplicate ids, timestamps,
 * filenames or paths, no absolute paths (POSIX or Windows) and no path
 * traversal.
 */
function parseManifest(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MigrationManifestError("manifest is not valid JSON.");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Array.isArray(parsed.migrations) ||
    typeof parsed.migrationCount !== "number" ||
    !Number.isInteger(parsed.migrationCount) ||
    parsed.migrationCount < 0
  ) {
    throw new MigrationManifestError("manifest is structurally invalid.");
  }

  if (parsed.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new MigrationManifestError(
      `unsupported manifest schemaVersion (expected ${MANIFEST_SCHEMA_VERSION}).`,
    );
  }
  if (parsed.algorithm !== MANIFEST_ALGORITHM) {
    throw new MigrationManifestError(
      `unsupported checksum algorithm (expected ${MANIFEST_ALGORITHM}).`,
    );
  }
  if (parsed.migrations.length !== parsed.migrationCount) {
    throw new MigrationManifestError(
      "migrations array length does not match migrationCount.",
    );
  }

  if (parsed.migrationCount === 0) {
    if (parsed.firstMigration !== null || parsed.latestMigration !== null) {
      throw new MigrationManifestError(
        "firstMigration/latestMigration must be null when migrationCount is zero.",
      );
    }
  } else {
    if (
      typeof parsed.firstMigration !== "string" ||
      !MIGRATION_ID.test(parsed.firstMigration)
    ) {
      throw new MigrationManifestError(
        "firstMigration must be a three-digit migration id.",
      );
    }
    if (
      typeof parsed.latestMigration !== "string" ||
      !MIGRATION_ID.test(parsed.latestMigration)
    ) {
      throw new MigrationManifestError(
        "latestMigration must be a three-digit migration id.",
      );
    }
  }

  const seenIds = new Set();
  const seenTimestamps = new Set();
  const seenFiles = new Set();
  const seenPaths = new Set();
  parsed.migrations.forEach((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw new MigrationManifestError(
        `migrations[${index}] must be an object.`,
      );
    }
    const { id, timestamp, file, path, sha256 } = entry;
    if (typeof id !== "string" || !MIGRATION_ID.test(id)) {
      throw new MigrationManifestError(
        `migrations[${index}].id must be a three-digit migration id.`,
      );
    }
    if (typeof timestamp !== "string" || !MIGRATION_TIMESTAMP.test(timestamp)) {
      throw new MigrationManifestError(
        `migrations[${index}].timestamp must be a 14-digit timestamp.`,
      );
    }
    if (typeof file !== "string" || !MIGRATION_NAME.test(file)) {
      throw new MigrationManifestError(
        `migrations[${index}].file does not match the naming convention.`,
      );
    }
    if (
      typeof path !== "string" ||
      path.startsWith("/") ||
      WINDOWS_ABSOLUTE_PATH.test(path) ||
      path.includes("..") ||
      path !== `supabase/migrations/${file}`
    ) {
      throw new MigrationManifestError(
        `migrations[${index}].path must be the relative supabase/migrations/<file> path.`,
      );
    }
    if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
      throw new MigrationManifestError(
        `migrations[${index}].sha256 must be a lowercase 64-character hex digest.`,
      );
    }
    if (seenIds.has(id)) {
      throw new MigrationManifestError(`duplicate migration id: ${id}.`);
    }
    if (seenTimestamps.has(timestamp)) {
      throw new MigrationManifestError(
        `duplicate migration timestamp: ${timestamp}.`,
      );
    }
    if (seenFiles.has(file)) {
      throw new MigrationManifestError(
        `duplicate migration filename: ${file}.`,
      );
    }
    if (seenPaths.has(path)) {
      throw new MigrationManifestError(`duplicate migration path: ${path}.`);
    }
    seenIds.add(id);
    seenTimestamps.add(timestamp);
    seenFiles.add(file);
    seenPaths.add(path);
  });

  if (parsed.migrationCount > 0) {
    const firstEntry = parsed.migrations[0];
    const lastEntry = parsed.migrations[parsed.migrations.length - 1];
    if (parsed.firstMigration !== firstEntry.id) {
      throw new MigrationManifestError(
        "firstMigration does not match the first entry in migrations.",
      );
    }
    if (parsed.latestMigration !== lastEntry.id) {
      throw new MigrationManifestError(
        "latestMigration does not match the last entry in migrations.",
      );
    }
  }

  return parsed;
}

/** Serialise a manifest to canonical pretty JSON with a trailing newline. */
function serializeManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

module.exports = {
  MANIFEST_SCHEMA_VERSION,
  MANIFEST_ALGORITHM,
  MIGRATION_NAME,
  MigrationManifestError,
  listMigrationFiles,
  hashFile,
  computeManifest,
  diffAgainstManifest,
  parseManifest,
  serializeManifest,
};
