import { randomUUID } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet } from 'jose';
import { OperatorGuard } from '../../src/common/guards/operator.guard';
import type { AppConfig } from '../../src/config/app-config';
import type { Keys } from '../../src/security/keys.service';
import { TestIssuer } from '../support/tokens';

/** 015 R-1109: a console operator or the server's credential, one at a time, and nobody else. */
describe('operator guard', () => {
  const CREDENTIAL = 'credential_of_the_server_0123456789';
  let issuer: TestIssuer;
  let guard: OperatorGuard;

  beforeAll(async () => {
    issuer = await TestIssuer.start();
    const keys = { jwks: createRemoteJWKSet(new URL(issuer.jwksUrl)) } as Keys;
    guard = new OperatorGuard({ get: () => CREDENTIAL } as unknown as ConfigService<AppConfig, true>, keys);
  });
  afterAll(() => issuer.stop());

  async function enter(headers: Record<string, string>) {
    const req = { header: (name: string) => headers[name], operator: undefined };
    await guard.canActivate({ switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext);
    return req.operator;
  }
  const refused = (headers: Record<string, string>) => expect(enter(headers)).rejects.toMatchObject({ status: 401 });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  it('lets an operator in, by id', async () => {
    const id = randomUUID();
    expect(await enter(bearer(await issuer.operatorToken({ sub: id })))).toEqual({ id });
  });

  it('lets the server in, naming nobody', async () => {
    expect(await enter({ 'x-operator-credential': CREDENTIAL })).toEqual({ id: null });
  });

  it('refuses neither, both, and a wrong credential', async () => {
    await refused({});
    await refused({ 'x-operator-credential': CREDENTIAL, ...bearer(await issuer.operatorToken()) });
    await refused({ 'x-operator-credential': `${CREDENTIAL.slice(0, -1)}x` });
    await refused({ 'x-operator-credential': '' });
  });

  it("refuses a gym's sessions and a service's token", async () => {
    await refused(bearer(await issuer.session(randomUUID())));
    await refused(bearer(await issuer.clientSession(randomUUID())));
    await refused(bearer(await issuer.service({ aud: 'virtue-console' })));
  });

  it.each([
    ['another type', { typ: 'JWT' }],
    ['a service type', { typ: 'svc+jwt' }],
    ['another audience', { aud: 'platform-subscription' }],
    ['another issuer', { iss: 'someone' }],
    ['another use', { claims: { token_use: 'service' } }],
    ['no use', { claims: { token_use: undefined } }],
    ['a gym', { claims: { tenant: randomUUID() } }],
    ['a staff member', { claims: { staff: randomUUID() } }],
    ['a client', { claims: { client: randomUUID() } }],
    ['permissions', { claims: { perms: [] } }],
    ['a scope', { claims: { scope: '' } }],
    ['no session', { claims: { sid: undefined } }],
    ['someone who is not an id', { sub: 'server' }],
    ['11 seconds past its end', { expiresIn: -11 }],
  ])('refuses a token with %s', async (_, wrong) => {
    await refused(bearer(await issuer.operatorToken(wrong)));
  });

  it('allows 10 seconds between clocks', async () => {
    await expect(enter(bearer(await issuer.operatorToken({ expiresIn: -8 })))).resolves.toBeDefined();
  });
});
