import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseYaml, collectRunScripts, YamlValue } from './mini-yaml';

/**
 * Supply-chain / workflow-security guardrails for the GitHub Actions workflows.
 * Parses each workflow with the in-repo YAML-subset parser and asserts the
 * least-privilege, no-publish, no-deploy invariants required by Phase 18.2–18.3.
 */
const REPO_ROOT = resolve(process.cwd(), '..', '..');
const WORKFLOWS = resolve(REPO_ROOT, '.github', 'workflows');

function load(name: string): { text: string; doc: Record<string, YamlValue> } {
  const text = readFileSync(resolve(WORKFLOWS, name), 'utf8');
  return { text, doc: parseYaml(text) as Record<string, YamlValue> };
}

const release = load('backend-release.yml');
const gate = load('backend-quality-gate.yml');

function jobs(
  doc: Record<string, YamlValue>,
): Record<string, Record<string, YamlValue>> {
  return (doc.jobs ?? {}) as Record<string, Record<string, YamlValue>>;
}

// Deploy/publish CLIs that must never appear in a run body in this phase.
const FORBIDDEN_COMMANDS = [
  /docker\s+push/,
  /docker\s+image\s+push/,
  /buildx[^\n]*--push/,
  /kubectl\s+(apply|rollout|set)/,
  /flyctl?\s+deploy/,
  /gcloud\s+run\s+deploy/,
  /aws\s+ecs\s+(update-service|deploy)/,
  /aws\s+lambda\s+update-function/,
  /helm\s+(install|upgrade)/,
  /terraform\s+apply/,
  /supabase\s+db\s+push/,
  /supabase\s+link/,
  /psql\s+/,
];

describe('every workflow: no pull_request_target and no untrusted publish/deploy', () => {
  for (const [name, wf] of [
    ['backend-release.yml', release],
    ['backend-quality-gate.yml', gate],
  ] as const) {
    it(`${name} never uses pull_request_target`, () => {
      expect(wf.text).not.toMatch(/pull_request_target/);
      const on = wf.doc.on as Record<string, YamlValue>;
      expect(Object.keys(on)).not.toContain('pull_request_target');
    });

    it(`${name} has no forbidden publish/deploy commands`, () => {
      const scripts = collectRunScripts(wf.doc).join('\n');
      for (const re of FORBIDDEN_COMMANDS) {
        expect(scripts).not.toMatch(re);
      }
    });

    it(`${name} declares least-privilege top-level permissions (contents: read)`, () => {
      expect(wf.doc.permissions).toEqual({ contents: 'read' });
    });

    it(`${name} declares a concurrency group`, () => {
      const concurrency = wf.doc.concurrency as Record<string, YamlValue>;
      expect(typeof concurrency.group).toBe('string');
    });

    it(`${name} sets an explicit timeout on every job`, () => {
      for (const [, job] of Object.entries(jobs(wf.doc))) {
        expect(typeof job['timeout-minutes']).toBe('number');
      }
    });

    it(`${name} references no repository secrets (no production secret access)`, () => {
      // Neither workflow reads any `secrets.*` context — no GITHUB_TOKEN, no
      // registry credentials, no environment secrets.
      expect(wf.text).not.toMatch(/\$\{\{\s*secrets\./);
    });

    it(`${name} multi-line run steps use 'set -euo pipefail'`, () => {
      for (const script of collectRunScripts(wf.doc)) {
        if (script.includes('\n')) {
          expect(script).toMatch(/set -euo pipefail/);
        }
      }
    });
  }
});

describe('backend-release.yml: manual-only, no publish, no deploy', () => {
  it('triggers only on workflow_dispatch', () => {
    const on = release.doc.on as Record<string, YamlValue>;
    expect(Object.keys(on)).toEqual(['workflow_dispatch']);
  });

  it('does not request packages/deployments/id-token permissions', () => {
    // The whole permissions block is exactly { contents: read } — proven above;
    // re-assert the dangerous scopes are absent from the file text too.
    expect(release.text).not.toMatch(/packages:\s*write/);
    expect(release.text).not.toMatch(/id-token:\s*write/);
    expect(release.text).not.toMatch(/deployments:\s*write/);
  });

  it('never cancels an in-flight release', () => {
    const concurrency = release.doc.concurrency as Record<string, YamlValue>;
    expect(concurrency['cancel-in-progress']).toBe(false);
  });

  it('validates the release SHA via env, not inline interpolation into a shell', () => {
    // The untrusted input must be consumed as an env var ($INPUT_SHA), never
    // interpolated as ${{ github.event.inputs.sha }} inside a run body.
    for (const script of collectRunScripts(release.doc)) {
      expect(script).not.toMatch(/\$\{\{\s*github\.event\.inputs\./);
    }
    expect(release.text).toMatch(
      /INPUT_SHA:\s*\$\{\{\s*github\.event\.inputs\.sha\s*\}\}/,
    );
    expect(release.text).toMatch(/\^\[0-9a-f\]\{40\}\$/);
  });

  it('has an explicit publication/deployment BLOCKED status and no deploy job', () => {
    expect(release.text).toMatch(/PUBLICATION: BLOCKED/);
    expect(release.text).toMatch(/DEPLOYMENT: BLOCKED/);
    expect(Object.keys(jobs(release.doc))).not.toContain('deploy');
    expect(release.text).not.toMatch(/name:\s*Deploy successfully/i);
  });

  it('uploads artifacts with a bounded retention and safe contents', () => {
    expect(release.text).toMatch(/retention-days:\s*7/);
    expect(release.text).toMatch(/if-no-files-found:\s*error/);
  });

  it('runs migration immutability and preflight', () => {
    const scripts = collectRunScripts(release.doc).join('\n');
    expect(scripts).toMatch(/migrations:manifest:verify/);
    expect(scripts).toMatch(/release-preflight\.cjs/);
  });

  it('actually invokes the real container smoke script, not an echo placeholder', () => {
    const scripts = collectRunScripts(release.doc).join('\n');
    expect(scripts).toMatch(/\.\/scripts\/smoke-container\.sh/);
    // The previous no-op echoed that smoke was "skipped here" — that must be gone.
    expect(scripts).not.toMatch(/[Ss]kipped here/);
  });

  it('starts a local disposable Supabase stack before the smoke step, in the same job', () => {
    const buildJob = jobs(release.doc)['build-and-preflight'] as {
      steps: { name?: string; run?: string; uses?: string }[];
    };
    expect(buildJob).toBeDefined();
    const names = buildJob.steps.map((s) => s.run ?? s.uses ?? '');
    const supabaseStartIndex = buildJob.steps.findIndex(
      (s) => s.run === 'supabase start',
    );
    const smokeIndex = buildJob.steps.findIndex((s) =>
      (s.run ?? '').includes('./scripts/smoke-container.sh'),
    );
    const checkoutIndex = buildJob.steps.findIndex(
      (s) => s.uses === 'actions/checkout@v4',
    );
    expect(supabaseStartIndex).toBeGreaterThan(-1);
    expect(smokeIndex).toBeGreaterThan(-1);
    expect(checkoutIndex).toBeGreaterThan(-1);
    // Ordering: checkout (at the validated SHA) -> Supabase started -> smoke.
    expect(checkoutIndex).toBeLessThan(supabaseStartIndex);
    expect(supabaseStartIndex).toBeLessThan(smokeIndex);
    expect(names.join(' ')).toMatch(/supabase\/setup-cli@v1/);
  });

  it('checks out the exact validated SHA before any smoke/build step in build-and-preflight', () => {
    const buildJob = jobs(release.doc)['build-and-preflight'] as {
      steps: { name?: string; with?: Record<string, YamlValue> }[];
    };
    const checkout = buildJob.steps.find((s) => s.with?.ref !== undefined);
    expect(checkout?.with?.ref).toBe(
      '${{ needs.validate-identity.outputs.sha }}',
    );
  });

  it('stops the Supabase stack after smoke with an always() cleanup step', () => {
    const buildJob = jobs(release.doc)['build-and-preflight'] as {
      steps: { name?: string; run?: string; if?: string }[];
    };
    const stopStep = buildJob.steps.find(
      (s) => s.run === 'supabase stop --no-backup',
    );
    expect(stopStep).toBeDefined();
    expect(stopStep?.if).toBe('always()');
  });

  it('still has no publish/deploy command anywhere, even with the real smoke step wired in', () => {
    const scripts = collectRunScripts(release.doc).join('\n');
    for (const re of FORBIDDEN_COMMANDS) {
      expect(scripts).not.toMatch(re);
    }
    expect(scripts).not.toMatch(/docker\s+login/);
  });
});

describe('backend-quality-gate.yml: full PR gate plus local container smoke', () => {
  it('runs on pull_request and push to main only', () => {
    const on = gate.doc.on as Record<string, YamlValue>;
    expect(Object.keys(on).sort()).toEqual(['pull_request', 'push']);
  });

  it('preserves all required checks', () => {
    const scripts = collectRunScripts(gate.doc).join('\n');
    for (const needle of [
      'pnpm format:check',
      'pnpm lint',
      'pnpm typecheck',
      'pnpm test',
      'pnpm test:integration',
      'pnpm test:e2e',
      'pnpm build',
      'supabase test db',
      'pnpm security:secrets',
      'pnpm security:audit',
      'pnpm migrations:manifest:verify',
    ]) {
      expect(scripts).toContain(needle);
    }
  });

  it('adds a local container build + smoke job that never publishes', () => {
    const j = jobs(gate.doc);
    expect(Object.keys(j)).toContain('container-smoke');
    const scripts = collectRunScripts(gate.doc).join('\n');
    expect(scripts).toContain('pnpm ci:container');
    expect(scripts).not.toMatch(/docker\s+push/);
  });
});
