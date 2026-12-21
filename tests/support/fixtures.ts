import { randomUUID } from 'node:crypto';
import { waitFor } from './wait';
import { PRIVACY, type RunningService, TERMS } from './service';

let n = 0;
/** A short code no other test has used, even in a reused database. */
export const slug = (p = 'gym') => `${p}-${randomUUID().slice(0, 8)}`;
export const email = () => `owner-${randomUUID().slice(0, 8)}@example.test`;

export async function plan(svc: RunningService, over: Record<string, unknown> = {}) {
  const res = await svc.op('POST', '/operator/v1/plans', {
    name: `Plan ${randomUUID().slice(0, 8)} ${n++}`,
    monthlyPrice: '40000.00',
    yearlyPrice: '400000.00',
    currency: 'COP',
    ...over,
  });
  if (res.status !== 201) throw new Error(`plan not created: ${res.status} ${res.text}`);
  return res.body as { id: string; name: string };
}

/** Withdraws the plan or offers it again, over whatever version it has. */
export async function setOffered(svc: RunningService, id: string, how: 'withdraw' | 'offer') {
  const { etag } = await svc.console('GET', `/operator/v1/plans/${id}`);
  const res = await svc.console('POST', `/operator/v1/plans/${id}/${how}`, undefined, { ifMatch: etag });
  if (res.status !== 200) throw new Error(`plan not changed: ${res.status} ${res.text}`);
}

export const signupBody = (planId: string, over: Record<string, unknown> = {}) => ({
  gymName: 'Gimnasio Norte',
  slug: slug(),
  currency: 'COP',
  timezone: 'America/Bogota',
  owner: { firstName: 'Ana', lastName: 'Ruiz', email: email(), documentType: 'CC', documentNumber: '1020304050' },
  planId,
  period: 'MONTHLY',
  termsVersion: TERMS,
  privacyVersion: PRIVACY,
  ...over,
});

/** The newest confirmation token the relay handed the (fake) broker for `to`, other than `after`. */
export async function tokenFor(svc: RunningService, to: string, after?: string): Promise<string> {
  const msg = await waitFor(async () =>
    svc.published.findLast((p) => p.body.eventType === 'notification.message.send' && p.body.payload?.type === 'SIGNUP_CONFIRMATION' && p.body.payload?.to === to && p.body.payload?.capability !== after),
  );
  if (!msg) throw new Error(`no SIGNUP_CONFIRMATION for ${to}`);
  return msg.body.payload.capability as string;
}

/** Submits, confirms, and waits for DONE. Returns the sign-up's tenant id. */
export async function signUp(svc: RunningService, planId: string, over: Record<string, unknown> = {}) {
  const body = signupBody(planId, over);
  const sub = await svc.call('POST', '/public/v1/signups', undefined, body);
  if (sub.status !== 202) throw new Error(`submit ${sub.status} ${sub.text}`);
  const token = await tokenFor(svc, body.owner.email.toLowerCase());
  await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
  const done = await waitFor(async () => (await svc.call('POST', '/public/v1/signups/confirm', undefined, { token })).body?.status === 'DONE');
  if (!done) throw new Error('sign-up did not finish');
  return { body, token, tenantId: svc.peers.gyms.get(body.slug)! };
}
