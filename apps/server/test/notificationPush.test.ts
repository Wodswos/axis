import { EventEmitter } from 'node:events';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { PushTransport } from '../src/notifications/push';
import type { PushJob } from '../src/notifications/store';

const wire = vi.hoisted(() => ({ host: '', headers: {} as Record<string, string>, payload: '', status: 200, response: '{}' }));
vi.mock('node:http2', async () => {
  const { EventEmitter } = await import('node:events');
  return { connect: (host: string) => {
    wire.host = host;
    return Object.assign(new EventEmitter(), { destroy() {}, request(headers: Record<string, string>) {
      wire.headers = headers;
      const request = new EventEmitter();
      return Object.assign(request, { end(body: string) { wire.payload = body; queueMicrotask(() => { request.emit('response', { ':status': wire.status }); request.emit('data', wire.response); request.emit('end'); }); } });
    } });
  } };
});
let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'axis-push-')); mkdirSync(join(directory, 'notifications')); wire.status = 200; wire.response = '{}'; });
afterEach(() => { vi.unstubAllGlobals(); rmSync(directory, { recursive: true, force: true }); });
const job = (provider: 'apns' | 'fcm' = 'apns'): PushJob => ({ attempts: 0, device: { id: 'device', owner: 'owner', provider, token: 'a'.repeat(64), environment: 'development', updatedAt: Date.now() }, notification: { id: 1, ownerId: 'owner', key: 'run:1:completed', kind: 'agent.completed', title: 'Private task title', body: 'Private summary', agentId: 'agent', createdAt: Date.now(), expiresAt: Date.now() + 3600000 } });
it('signs APNs JWTs, selects sandbox/production and protects previews while carrying click identity', async () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  writeFileSync(join(directory, 'notifications/key.p8'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(join(directory, 'notifications/config.json'), JSON.stringify({ apns: { teamId: 'TEAM', keyId: 'KEY', keyFile: 'key.p8', topic: 'app.cortex.ios' } }));
  const transport = new PushTransport(directory);
  expect(transport.status().apns).toBe(true);
  expect(await transport.send(job(), false)).toMatchObject({ state: 'sent' });
  expect(wire.host).toBe('https://api.sandbox.push.apple.com');
  const parts = wire.headers.authorization.slice(7).split('.');
  expect(verify('sha256', Buffer.from(parts.slice(0, 2).join('.')), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'))).toBe(true);
  expect(wire.headers['apns-topic']).toBe('app.cortex.ios');
  expect(wire.payload).not.toContain('Private');
  expect(JSON.parse(wire.payload)).toMatchObject({ ownerId: 'owner', notificationId: 1, agentId: 'agent' });
  const production = job(); production.device.environment = 'production';
  await transport.send(production, true); expect(wire.host).toBe('https://api.push.apple.com'); expect(wire.payload).toContain('Private task title');
  wire.status = 410; wire.response = '{"reason":"Unregistered"}'; expect(await transport.send(job(), false)).toMatchObject({ state: 'invalid' });
  wire.status = 503; expect(await transport.send(job(), false)).toMatchObject({ state: 'retry' });
});
it('uses FCM v1 OAuth with reusable short-lived credentials and only invalidates unregistered devices', async () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(join(directory, 'notifications/account.json'), JSON.stringify({ client_email: 'fixture@example.com', private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), project_id: 'fixture' }));
  writeFileSync(join(directory, 'notifications/config.json'), JSON.stringify({ fcm: { serviceAccountFile: 'account.json' } }));
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'temporary-token', expires_in: 3600 }))).mockResolvedValueOnce(new Response('{}')).mockResolvedValueOnce(new Response(JSON.stringify({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }), { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  const transport = new PushTransport(directory);
  expect(await transport.send(job('fcm'), false)).toMatchObject({ state: 'sent' });
  const request = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(request.message.android.notification.channel_id).toBe('axis-agent'); expect(request.message.notification.title).not.toContain('Private');
  expect(request.message.data.notificationId).toBe('1');
  expect(await transport.send(job('fcm'), true)).toMatchObject({ state: 'invalid' }); expect(fetcher).toHaveBeenCalledTimes(3);
});
it('reports absent credentials without pretending to deliver', async () => {
  const transport = new PushTransport(directory);
  expect(transport.status()).toEqual({ apns: false, fcm: false });
  expect(await transport.send(job(), false)).toEqual({ state: 'retry', code: 'not_configured' });
});
