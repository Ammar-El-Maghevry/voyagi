#!/usr/bin/env node
// Validate a provider-neutral release manifest (Phase 18.2–18.3).
//
// Enforces the manifest schema and — critically — that the manifest is free of
// secrets, credentials, connection strings, private keys, local absolute paths,
// malformed SHA/digest values and mutable `latest` tags. Fails closed.
//
// Usage:
//   node verify-release-manifest.cjs <path-to-manifest.json>
//   node verify-release-manifest.cjs           # reads manifest JSON from stdin

'use strict';

const { readFileSync } = require('node:fs');
const { FULL_SHA } = require('./release-lib.cjs');

const IMAGE_REPOSITORY_PLACEHOLDER = 'REGISTRY_HOST/OWNER/voyagi-backend';
const IMAGE_DIGEST_PLACEHOLDER = 'sha256:PENDING-REGISTRY-PUBLICATION';

const ALLOWED_RELEASE_STATUS = new Set([
  'validated-not-published',
  'publication-blocked',
  'deployment-blocked',
]);
const ALLOWED_PUBLICATION_STATUS = new Set([
  'publication-blocked',
  'published',
]);
const ALLOWED_DEPLOYMENT_STATUS = new Set([
  'deployment-blocked',
  'deployed',
  'staging-verified',
  'production-released',
]);

// Keys that must never appear anywhere in a manifest (case-insensitive).
const FORBIDDEN_KEY =
  /(password|passwd|secret|token|api[-_]?key|private[-_]?key|credential|connection[-_]?string|access[-_]?key)/i;

// Value shapes that indicate a leaked secret or an unsafe local path.
const SECRET_VALUE_PATTERNS = Object.freeze([
  {
    name: 'private-key',
    re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  },
  {
    name: 'credentialed-db-url',
    re: /\b(?:postgres(?:ql)?|mysql|mongodb)(?:\+srv)?:\/\/[^\s:@/]+:[^\s:@/]+@/,
  },
  { name: 'aws-access-key-id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'github-token', re: /\bgh[pousr]_[0-9A-Za-z]{36,}\b/ },
  // Absolute local filesystem paths (POSIX /home, /Users, /root, or Windows).
  {
    name: 'local-absolute-path',
    re: /(^|["'\s])(\/(home|Users|root|var|tmp|etc)\/|[A-Za-z]:\\)/,
  },
  // Any `file:` URL scheme (case-insensitive, optional leading whitespace).
  // Checked independently of local-absolute-path: a file:// prefix puts a `/`
  // immediately before the path, which defeats that regex's boundary anchor.
  // Anchored at the start so a normal https:// URL whose path/query merely
  // contains the text "file:" is never a false positive.
  { name: 'file-url', re: /^[ \t]*file:/i },
]);

const MUTABLE_LATEST = /(^|[:/-])latest$/i;

/** Recursively walk an object, invoking visit(key, value, path) on scalars. */
function walk(node, path, visit) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, `${path}[${i}]`, visit));
    return;
  }
  if (node !== null && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_KEY.test(k)) {
        visit.forbiddenKey(k, `${path}.${k}`);
      }
      walk(v, `${path}.${k}`, visit);
    }
    return;
  }
  if (typeof node === 'string') visit.scalar(node, path);
}

/**
 * Validate a release manifest object. Returns an array of problem strings
 * (empty means valid). Pure — no I/O.
 */
function validateReleaseManifest(manifest) {
  const problems = [];
  if (typeof manifest !== 'object' || manifest === null) {
    return ['manifest must be a JSON object.'];
  }

  const check = (cond, msg) => {
    if (!cond) problems.push(msg);
  };

  check(
    manifest.kind === 'voyagi.release-manifest',
    'kind must be "voyagi.release-manifest".',
  );
  check(
    typeof manifest.schemaVersion === 'string',
    'schemaVersion is required.',
  );
  check(
    ALLOWED_RELEASE_STATUS.has(manifest.releaseStatus),
    `releaseStatus must be one of: ${[...ALLOWED_RELEASE_STATUS].join(', ')}.`,
  );
  check(
    ALLOWED_PUBLICATION_STATUS.has(manifest.publicationStatus),
    `publicationStatus must be one of: ${[...ALLOWED_PUBLICATION_STATUS].join(', ')}.`,
  );
  check(
    ALLOWED_DEPLOYMENT_STATUS.has(manifest.deploymentStatus),
    `deploymentStatus must be one of: ${[...ALLOWED_DEPLOYMENT_STATUS].join(', ')}.`,
  );
  check(
    manifest.environment === 'staging' || manifest.environment === 'production',
    'environment must be staging or production.',
  );
  check(
    typeof manifest.commitSha === 'string' && FULL_SHA.test(manifest.commitSha),
    'commitSha must be a full 40-hex SHA.',
  );

  const image = manifest.image ?? {};
  check(
    typeof image.immutableTag === 'string' &&
      !MUTABLE_LATEST.test(image.immutableTag),
    'image.immutableTag must be present and must not be a mutable "latest" tag.',
  );
  check(
    typeof image.immutableTag === 'string' &&
      /^sha-[0-9a-f]{40}$/.test(image.immutableTag),
    'image.immutableTag must be "sha-<40 hex>".',
  );
  // Digest: either the explicit placeholder, or a real sha256 digest — never latest.
  check(
    image.digest === IMAGE_DIGEST_PLACEHOLDER ||
      (typeof image.digest === 'string' &&
        /^sha256:[0-9a-f]{64}$/.test(image.digest)),
    'image.digest must be the pending placeholder or a valid sha256:<64 hex> digest.',
  );

  const migrations = manifest.migrations ?? {};
  check(typeof migrations.count === 'number', 'migrations.count is required.');
  check(Array.isArray(migrations.ids), 'migrations.ids must be an array.');
  check(
    typeof manifest.health?.liveness === 'string' &&
      typeof manifest.health?.readiness === 'string',
    'health.liveness and health.readiness are required.',
  );

  // Consistency: the pending placeholder digest is valid ONLY for the fully
  // blocked (not-published, not-deployed) state; any progressed state — a
  // published image, or a deployment status other than deployment-blocked —
  // requires a real sha256 digest. This is enforced in both directions:
  // blocked statuses must keep the placeholder, and non-blocked statuses must
  // not keep it.
  const digest = manifest.image?.digest;
  const hasPlaceholderDigest = digest === IMAGE_DIGEST_PLACEHOLDER;
  const hasRealDigest =
    typeof digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(digest);
  const publicationBlocked =
    manifest.publicationStatus === 'publication-blocked';
  const deploymentBlocked = manifest.deploymentStatus === 'deployment-blocked';

  if (publicationBlocked) {
    check(
      hasPlaceholderDigest,
      'a publication-blocked manifest must keep the pending digest placeholder.',
    );
    check(
      deploymentBlocked,
      'a publication-blocked manifest cannot be deployed.',
    );
  } else {
    // publicationStatus === 'published'.
    check(
      hasRealDigest,
      'a published manifest must carry a real sha256 image digest, not the pending placeholder.',
    );
  }

  if (!deploymentBlocked) {
    // deploymentStatus is deployed | staging-verified | production-released.
    check(
      hasRealDigest,
      'a deployed manifest must carry a real sha256 image digest, not the pending placeholder.',
    );
    check(
      !publicationBlocked,
      'deployment cannot claim success while publication remains blocked.',
    );
  }

  // Secret / unsafe-value / mutable-tag scan across the whole document.
  walk(manifest, '$', {
    forbiddenKey(key, path) {
      problems.push(`forbidden secret-bearing key "${key}" at ${path}.`);
    },
    scalar(value, path) {
      for (const { name, re } of SECRET_VALUE_PATTERNS) {
        if (re.test(value)) {
          problems.push(`possible ${name} value at ${path}.`);
        }
      }
      if (MUTABLE_LATEST.test(value)) {
        problems.push(`mutable "latest" tag value at ${path}.`);
      }
    },
  });

  return problems;
}

function main(argv) {
  if (argv.length > 1) {
    process.stderr.write(
      'release:manifest:verify: unexpected extra arguments (expected zero arguments for stdin, or exactly one manifest path).\n',
    );
    return 2;
  }
  const path = argv[0];
  let text;
  try {
    text = path ? readFileSync(path, 'utf8') : readFileSync(0, 'utf8');
  } catch (error) {
    process.stderr.write(
      `release:manifest:verify: unable to read manifest (${error.code ?? 'error'}).\n`,
    );
    return 2;
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    process.stderr.write(
      'release:manifest:verify: manifest is not valid JSON.\n',
    );
    return 2;
  }
  const problems = validateReleaseManifest(manifest);
  if (problems.length === 0) {
    process.stdout.write(
      `release:manifest:verify: manifest valid (status ${manifest.releaseStatus}, publication ${manifest.publicationStatus}, deployment ${manifest.deploymentStatus}).\n`,
    );
    return 0;
  }
  process.stderr.write(
    `release:manifest:verify: ${problems.length} problem(s):\n`,
  );
  for (const p of problems) process.stderr.write(`  - ${p}\n`);
  return 1;
}

module.exports = {
  validateReleaseManifest,
  IMAGE_REPOSITORY_PLACEHOLDER,
  IMAGE_DIGEST_PLACEHOLDER,
  main,
};

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
