import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Guardrails for the Phase 18.2–18.3 operational contract documents. These
 * assert that the critical, safety-bearing invariants stay written down and are
 * never silently dropped — in particular observability secret-redaction rules
 * and metrics label restrictions (no PII / high-cardinality labels).
 */
const REPO_ROOT = resolve(process.cwd(), '..', '..');
const OPS = resolve(REPO_ROOT, 'docs', 'operations');

function doc(name: string): string {
  const path = resolve(OPS, name);
  expect(existsSync(path)).toBe(true);
  return readFileSync(path, 'utf8');
}

const REQUIRED_DOCS = [
  'phase-18.2-18.3-discovery.md',
  'container-registry-contract.md',
  'deployment-adapter-contract.md',
  'github-environments-contract.md',
  'database-migration-release-policy.md',
  'database-backup-recovery-contract.md',
  'application-rollback-policy.md',
  'observability-contract.md',
  'metrics-performance-contract.md',
  'alerting-contract.md',
  'staging-release-validation.md',
  'production-release-procedure.md',
  'incident-response-runbook.md',
  'phase-18.2-18.3-status.md',
];

describe('operations documentation exists', () => {
  it.each(REQUIRED_DOCS)('has %s', (name) => {
    expect(doc(name).length).toBeGreaterThan(200);
  });
});

describe('observability contract enforces secret redaction', () => {
  const text = doc('observability-contract.md').toLowerCase();
  it('requires secret-free / credential-free logs', () => {
    expect(text).toMatch(/secret-free|credential-free|redact/);
  });
  it('forbids logging authorization/cookie and connection strings', () => {
    expect(text).toContain('authorization');
    expect(text).toContain('cookie');
    expect(text).toMatch(/connection string/);
  });
  it('requires correlation id and service/environment labels', () => {
    expect(text).toMatch(/correlation id/);
    expect(text).toMatch(/service.*environment|environment.*service/);
  });
});

describe('metrics contract restricts labels (no PII / bounded cardinality)', () => {
  const text = doc('metrics-performance-contract.md').toLowerCase();
  it('forbids user id / phone / email labels', () => {
    expect(text).toMatch(/no user identifiers as labels|never label/);
    expect(text).toContain('phone');
    expect(text).toContain('email');
  });
  it('requires bounded cardinality and route (not raw URL) labels', () => {
    expect(text).toMatch(/bounded cardinality/);
    expect(text).toMatch(/route.*not.*url|not the raw url/);
  });
  it('forbids secrets in metric names/labels/values', () => {
    expect(text).toMatch(/no secrets/);
  });
});

describe('registry & deployment contracts forbid latest and mutable production tags', () => {
  it('registry contract forbids latest and deploys by digest', () => {
    const text = doc('container-registry-contract.md').toLowerCase();
    expect(text).toMatch(/no `?latest`?/);
    expect(text).toMatch(/digest is the final deployment identity/);
  });
  it('deployment adapter deploys by immutable digest with no secret output', () => {
    const text = doc('deployment-adapter-contract.md').toLowerCase();
    expect(text).toMatch(/immutable.*digest|digest.*immutable/);
    expect(text).toMatch(/no secret output/);
  });
});

describe('blocked items are documented as BLOCKED, not faked', () => {
  it('status doc lists genuine BLOCKED external requirements', () => {
    const text = doc('phase-18.2-18.3-status.md');
    for (const needle of [
      'Image publication',
      'Production deployment',
      'Backup automation',
      'Monitoring vendor integration',
      'Final production release',
    ]) {
      expect(text).toContain(needle);
    }
    expect(text).toMatch(/BLOCKED/);
  });

  it('production procedure never claims a real release occurred', () => {
    const text = doc('production-release-procedure.md').replace(/\s+/g, ' ');
    expect(text).toMatch(/No real production release occurs in this phase/i);
  });
});
