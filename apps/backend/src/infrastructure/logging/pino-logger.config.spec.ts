import type { ConfigService } from '@nestjs/config';
import type { IncomingMessage } from 'node:http';
import { buildPinoParams } from './pino-logger.config';

function buildParams(
  app: Record<string, unknown>,
): ReturnType<typeof buildPinoParams> {
  const config = {
    getOrThrow: (key: string) =>
      key === 'logging' ? { level: 'info', pretty: false } : app,
  } as unknown as ConfigService;
  return buildPinoParams(config);
}

function customProps(app: Record<string, unknown>): Record<string, unknown> {
  const params = buildParams(app);
  const pinoHttp = params.pinoHttp as {
    customProps: (req: unknown) => Record<string, unknown>;
  };
  return pinoHttp.customProps({});
}

describe('revision-aware custom properties', () => {
  it('attaches revision when a validated release SHA is supplied', () => {
    const sha = 'a'.repeat(40);
    const props = customProps({
      nodeEnv: 'production',
      name: 'voyagi-api',
      releaseSha: sha,
    });
    expect(props.revision).toBe(sha);
  });

  it('omits the revision field entirely when no release SHA was supplied', () => {
    const props = customProps({ nodeEnv: 'test', name: 'voyagi-test' });
    expect('revision' in props).toBe(false);
  });

  it('does not replace correlationId/service/environment when revision is present', () => {
    const sha = 'b'.repeat(40);
    const props = customProps({
      nodeEnv: 'production',
      name: 'voyagi-api',
      releaseSha: sha,
    });
    expect('correlationId' in props).toBe(true);
    expect(props.service).toBe('voyagi-api');
    expect(props.environment).toBe('production');
    expect(props.revision).toBe(sha);
  });

  it('leaves redaction configuration intact', () => {
    const params = buildParams({ nodeEnv: 'production', name: 'voyagi-api' });
    const pinoHttp = params.pinoHttp as {
      redact: { paths: string[]; remove: boolean };
    };
    expect(pinoHttp.redact.paths).toEqual([
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
    ]);
    expect(pinoHttp.redact.remove).toBe(true);
  });
});

describe('pino request privacy', () => {
  it('serializes request metadata without passenger bodies, headers, or idempotency keys', () => {
    const config = {
      getOrThrow: (key: string) =>
        key === 'logging'
          ? { level: 'info', pretty: false }
          : { nodeEnv: 'test', name: 'voyagi-test' },
    } as unknown as ConfigService;
    const params = buildPinoParams(config);
    const pinoHttp = params.pinoHttp as {
      serializers: {
        req: (request: IncomingMessage & { id?: unknown }) => unknown;
      };
    };
    const request = {
      id: 'request-1',
      correlationId: undefined,
      method: 'POST',
      url: '/api/v1/bookings',
      headers: { 'idempotency-key': 'private-key' },
      body: {
        passengers: [
          {
            fullName: 'Private Passenger',
            phone: '+22236000000',
            documentNumber: 'PRIVATE-DOCUMENT',
          },
        ],
      },
    } as unknown as IncomingMessage & { id?: unknown };

    const serialized = pinoHttp.serializers.req(request);
    expect(serialized).toEqual({
      id: 'request-1',
      method: 'POST',
      url: '/api/v1/bookings',
    });
    expect(JSON.stringify(serialized)).not.toMatch(
      /Private Passenger|36000000|PRIVATE-DOCUMENT|private-key/i,
    );
  });
});
