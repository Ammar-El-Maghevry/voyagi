#!/usr/bin/env node
// Shared, dependency-free validators for the provider-neutral release tooling
// (Phase 18.2–18.3). Pure functions only: no I/O, no environment reads, no
// network, no secrets. Every validator FAILS CLOSED — an invalid value throws a
// ReleaseInputError whose message names the offending field and rule but never
// echoes a secret-shaped value.
//
// These validators enforce the release-identity invariants used across the
// release metadata, release manifest and preflight tools:
//   - release identity is an immutable full 40-hex commit SHA (never a branch);
//   - environments are exactly `staging` or `production`;
//   - image tags are immutable and never the mutable `latest` tag;
//   - free-form scalars carry no control characters, newlines or shell
//     metacharacters that could be interpolated unsafely downstream.

'use strict';

/** Raised for any invalid release input. Message is safe to print. */
class ReleaseInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReleaseInputError';
  }
}

const FULL_SHA = /^[0-9a-f]{40}$/;
const ENVIRONMENTS = Object.freeze(['staging', 'production']);
const SCHEMA_VERSION = '1.0.0';

// Any control character (incl. NUL, TAB, CR, LF) or DEL. Rejected everywhere.
// eslint-disable-next-line no-control-regex
const CONTROL_OR_NEWLINE = /[\x00-\x1f\x7f]/;
// A scalar that may be interpolated into a shell command, an image tag, a
// filename or a log line must additionally carry no whitespace and no shell
// metacharacters. Dots, hyphens, colons, slashes, `=`, `_`, `+`, `@` and `,`
// stay allowed so URLs, timestamps and tags validate.
// eslint-disable-next-line no-control-regex
const UNSAFE_SCALAR = /[\s;|&$`(){}\[\]<>\\"'*?!#~^\x00-\x1f\x7f]/;

/** True when the value contains any control character or newline. */
function hasControlChars(value) {
  return CONTROL_OR_NEWLINE.test(value);
}

/**
 * Assert a value is a non-empty string free of control chars and newlines.
 * This is the minimum bar for every string field (even human-readable ones).
 */
function assertPlainString(field, value) {
  if (typeof value !== 'string') {
    throw new ReleaseInputError(`${field} must be a string.`);
  }
  if (value.length === 0) {
    throw new ReleaseInputError(`${field} must not be empty.`);
  }
  if (hasControlChars(value)) {
    throw new ReleaseInputError(
      `${field} must not contain control characters or newlines.`,
    );
  }
  return value;
}

/**
 * Assert a value is safe to interpolate into shells, tags and filenames:
 * a non-empty string with no whitespace, control chars or shell metacharacters.
 */
function assertSafeScalar(field, value) {
  assertPlainString(field, value);
  if (UNSAFE_SCALAR.test(value)) {
    throw new ReleaseInputError(
      `${field} must not contain whitespace or shell metacharacters.`,
    );
  }
  return value;
}

/** Validate a full, immutable 40-character lowercase hex commit SHA. */
function assertFullSha(field, value) {
  assertPlainString(field, value);
  if (!FULL_SHA.test(value)) {
    throw new ReleaseInputError(
      `${field} must be a full 40-character lowercase hexadecimal commit SHA (abbreviated SHAs and branch names are rejected).`,
    );
  }
  return value;
}

/** Derive the 12-char short SHA from a validated full SHA. */
function shortSha(fullSha) {
  assertFullSha('commitSha', fullSha);
  return fullSha.slice(0, 12);
}

/** Validate the deployment environment (staging | production only). */
function assertEnvironment(field, value) {
  assertPlainString(field, value);
  if (!ENVIRONMENTS.includes(value)) {
    throw new ReleaseInputError(
      `${field} must be one of: ${ENVIRONMENTS.join(', ')}.`,
    );
  }
  return value;
}

/**
 * Validate a `owner/repo` repository identifier. Rejects shell metacharacters,
 * absolute paths, and anything that is not exactly two path segments.
 */
function assertRepository(field, value) {
  assertPlainString(field, value);
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(value)) {
    throw new ReleaseInputError(
      `${field} must be a valid "owner/repo" identifier.`,
    );
  }
  return value;
}

/** Validate a lowercase, DNS-like service/application name. */
function assertServiceName(field, value) {
  assertPlainString(field, value);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) {
    throw new ReleaseInputError(
      `${field} must be a lowercase DNS-like name (a-z, 0-9, hyphen).`,
    );
  }
  return value;
}

/**
 * Validate an optional semantic version tag. Returns the normalised `vX.Y.Z`
 * form, or null when not supplied. `latest` (in any casing) is always rejected.
 */
function normalizeSemanticVersion(field, value) {
  if (value === undefined || value === null || value === '') return null;
  assertSafeScalar(field, value);
  if (/^latest$/i.test(value)) {
    throw new ReleaseInputError(
      `${field} must not be the mutable tag "latest".`,
    );
  }
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
  if (!match) {
    throw new ReleaseInputError(
      `${field} must be a semantic version like v1.2.3 or 1.2.3-rc.1.`,
    );
  }
  const [, major, minor, patch, pre] = match;
  return `v${major}.${minor}.${patch}${pre ? `-${pre}` : ''}`;
}

/** Validate an ISO-8601 UTC timestamp (explicit, deterministic input). */
function assertIsoTimestamp(field, value) {
  assertSafeScalar(field, value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    throw new ReleaseInputError(
      `${field} must be an ISO-8601 UTC timestamp (e.g. 2026-07-24T00:00:00Z).`,
    );
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new ReleaseInputError(`${field} is not a valid timestamp.`);
  }
  return value;
}

/**
 * Assert an image tag is immutable: never `latest`, never a bare mutable name.
 * Immutable tags are the SHA tag (`sha-<40hex>`) or a semantic version tag.
 */
function assertImmutableTag(field, value) {
  assertSafeScalar(field, value);
  if (/(^|[:/-])latest$/i.test(value)) {
    throw new ReleaseInputError(`${field} must not be a mutable "latest" tag.`);
  }
  const isShaTag = /^sha-[0-9a-f]{40}$/.test(value);
  const isSemver = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
  if (!isShaTag && !isSemver) {
    throw new ReleaseInputError(
      `${field} must be an immutable tag: "sha-<40 hex>" or a semantic version.`,
    );
  }
  return value;
}

/** Build the canonical immutable SHA image tag for a validated full SHA. */
function immutableShaTag(fullSha) {
  return `sha-${assertFullSha('commitSha', fullSha)}`;
}

/**
 * Strict, testable CLI flag parser: turns `--key value` / `--key=value` pairs
 * into an object, validated against an explicit allowlist. Every caller must
 * pass its own documented option list — there is no implicit "accept
 * anything" mode, so an unlisted flag is always a hard error rather than a
 * silently-ignored no-op.
 *
 * Fails closed on: an unknown flag, a duplicate flag (in any combination of
 * `--key value` / `--key=value` syntax), an empty flag name, an empty value,
 * an unexpected positional argument, and a missing value (including a value
 * that merely looks like another flag, e.g. `--key --nextflag`). Every error
 * message names only the flag and the rule that was broken — the supplied
 * value is never echoed back.
 */
function parseFlags(argv, allowedKeys) {
  if (!Array.isArray(allowedKeys) || allowedKeys.length === 0) {
    throw new TypeError(
      "parseFlags requires a non-empty allowedKeys array (the CLI's exact documented option list).",
    );
  }
  const allowed = new Set(allowedKeys);
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== 'string' || !token.startsWith('--')) {
      throw new ReleaseInputError('Unexpected positional argument.');
    }
    const eq = token.indexOf('=');
    const key = eq === -1 ? token.slice(2) : token.slice(2, eq);
    if (key.length === 0) {
      throw new ReleaseInputError('Empty flag name.');
    }
    if (!allowed.has(key)) {
      throw new ReleaseInputError(`Unknown option: --${key}.`);
    }
    if (Object.prototype.hasOwnProperty.call(out, key)) {
      throw new ReleaseInputError(`Duplicate option: --${key}.`);
    }
    let value;
    if (eq !== -1) {
      value = token.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new ReleaseInputError(`Missing value for --${key}.`);
      }
      value = next;
      i += 1;
    }
    if (value.length === 0) {
      throw new ReleaseInputError(`Empty value for --${key}.`);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Validate a URL using the WHATWG `URL` implementation — never a prefix or
 * regex check. Control characters (including CR, LF and NUL) are rejected on
 * the RAW string first, because the URL parser silently strips or
 * percent-encodes some of them rather than failing. After a successful parse,
 * the protocol must be in the allowed set, the hostname must be non-empty,
 * and the URL must carry no embedded username/password. By default a query
 * string and fragment are permitted; pass `allowQuery: false` /
 * `allowFragment: false` to reject them (required for a base URL). Returns
 * the parsed `URL` on success. Errors never echo the supplied value.
 */
function assertSafeUrl(field, value, options = {}) {
  const protocols = options.protocols ?? ['https:'];
  const allowQuery = options.allowQuery ?? true;
  const allowFragment = options.allowFragment ?? true;
  if (typeof value !== 'string' || value.length === 0) {
    throw new ReleaseInputError(`${field} must be a non-empty string.`);
  }
  if (hasControlChars(value)) {
    throw new ReleaseInputError(
      `${field} must not contain control characters or newlines.`,
    );
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ReleaseInputError(`${field} must be a valid URL.`);
  }
  if (!protocols.includes(url.protocol)) {
    throw new ReleaseInputError(
      `${field} must use one of: ${protocols.join(', ')}.`,
    );
  }
  if (url.hostname.length === 0) {
    throw new ReleaseInputError(`${field} must have a non-empty hostname.`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new ReleaseInputError(
      `${field} must not contain embedded credentials.`,
    );
  }
  if (!allowQuery && url.search !== '') {
    throw new ReleaseInputError(`${field} must not contain a query string.`);
  }
  if (!allowFragment && url.hash !== '') {
    throw new ReleaseInputError(`${field} must not contain a fragment.`);
  }
  return url;
}

module.exports = {
  ReleaseInputError,
  SCHEMA_VERSION,
  ENVIRONMENTS,
  FULL_SHA,
  hasControlChars,
  assertPlainString,
  assertSafeScalar,
  assertFullSha,
  shortSha,
  assertEnvironment,
  assertRepository,
  assertServiceName,
  normalizeSemanticVersion,
  assertIsoTimestamp,
  assertImmutableTag,
  immutableShaTag,
  parseFlags,
  assertSafeUrl,
};
