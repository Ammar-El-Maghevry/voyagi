import { appConfig } from './app.config';

function withEnv<T>(env: Record<string, string | undefined>, run: () => T): T {
  const original = { ...process.env };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    return run();
  } finally {
    process.env = original;
  }
}

describe('appConfig', () => {
  it('exposes releaseSha from RELEASE_SHA when present', () => {
    const sha = 'a'.repeat(40);
    const config = withEnv({ RELEASE_SHA: sha }, () => appConfig());
    expect(config.releaseSha).toBe(sha);
  });

  it('omits releaseSha when RELEASE_SHA is unset', () => {
    const config = withEnv({ RELEASE_SHA: undefined }, () => appConfig());
    expect(config.releaseSha).toBeUndefined();
  });
});
