import {
  EnvironmentVariables,
  NodeEnvironment,
  validateEnvironment,
} from './env.validation';

describe('validateEnvironment', () => {
  it('accepts a valid, complete environment', () => {
    const result = validateEnvironment({
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'info',
    });

    expect(result).toBeInstanceOf(EnvironmentVariables);
    expect(result.NODE_ENV).toBe(NodeEnvironment.Production);
    expect(result.PORT).toBe(8080);
  });

  it('applies defaults when optional values are missing', () => {
    const result = validateEnvironment({});

    expect(result.NODE_ENV).toBe(NodeEnvironment.Development);
    expect(result.PORT).toBe(3000);
  });

  it('fails fast on an invalid NODE_ENV', () => {
    expect(() => validateEnvironment({ NODE_ENV: 'staging' })).toThrow(
      /Invalid environment configuration/,
    );
  });

  it('fails fast on an out-of-range PORT', () => {
    expect(() => validateEnvironment({ PORT: '70000' })).toThrow(
      /Invalid environment configuration/,
    );
  });

  it('fails fast on an unsupported LOG_LEVEL', () => {
    expect(() => validateEnvironment({ LOG_LEVEL: 'verbose' })).toThrow(
      /LOG_LEVEL/,
    );
  });
});

describe('RELEASE_SHA validation', () => {
  const FULL_SHA = 'a'.repeat(40);

  it('accepts a valid full 40-character lowercase hex SHA', () => {
    const result = validateEnvironment({ RELEASE_SHA: FULL_SHA });
    expect(result.RELEASE_SHA).toBe(FULL_SHA);
  });

  it('remains valid when RELEASE_SHA is absent (optional)', () => {
    const result = validateEnvironment({});
    expect(result.RELEASE_SHA).toBeUndefined();
  });

  it('rejects an abbreviated SHA', () => {
    expect(() =>
      validateEnvironment({ RELEASE_SHA: FULL_SHA.slice(0, 12) }),
    ).toThrow(/RELEASE_SHA/);
  });

  it('rejects an uppercase/malformed SHA (lowercase is the contract)', () => {
    expect(() =>
      validateEnvironment({ RELEASE_SHA: FULL_SHA.toUpperCase() }),
    ).toThrow(/RELEASE_SHA/);
  });

  it('rejects a branch name', () => {
    expect(() => validateEnvironment({ RELEASE_SHA: 'main' })).toThrow(
      /RELEASE_SHA/,
    );
  });

  it('rejects whitespace/control characters', () => {
    expect(() =>
      validateEnvironment({ RELEASE_SHA: `${FULL_SHA.slice(0, 39)}\n` }),
    ).toThrow(/RELEASE_SHA/);
  });
});
