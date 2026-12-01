import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createPrivateKey, sign, createHash } from 'node:crypto';
import { connect } from 'node:http2';
import type { PushJob } from './store';

interface PushConfig { apns?: { teamId: string; keyId: string; keyFile: string; topic: string }; fcm?: { serviceAccountFile: string } }
export type PushResult = { state: 'sent' | 'invalid' | 'retry'; code?: string };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(header: object, claims: object, key: string, algorithm: 'sha256' | 'RSA-SHA256') {
  const input = `${encode(header)}.${encode(claims)}`;
  return `${input}.${sign(algorithm, Buffer.from(input), { key: createPrivateKey(key), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
export class PushTransport {
  private directory: string;
  private oauth?: { fingerprint: string; token: string; expires: number };
  private appleJwt?: { fingerprint: string; token: string; expires: number };
  constructor(dataDir: string) { this.directory = join(dataDir, 'notifications'); }
  private config(): PushConfig {
    const file = process.env.AXIS_PUSH_CONFIG_FILE ?? join(this.directory, 'config.json');
    if (!existsSync(file)) return {};
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
  }
  private file(path: string) { return resolve(this.directory, path); }
  status() {
    const config = this.config();
    return { apns: !!(config.apns?.teamId && config.apns.keyId && config.apns.topic && config.apns.keyFile && existsSync(this.file(config.apns.keyFile))), fcm: !!(config.fcm?.serviceAccountFile && existsSync(this.file(config.fcm.serviceAccountFile))) };
  }
  async send(job: PushJob, preview: boolean): Promise<PushResult> {
    try {
      const config = this.config();
      if (job.device.provider === 'apns' && config.apns) return await this.apns(job, preview, config.apns);
      if (job.device.provider === 'fcm' && config.fcm) return await this.fcm(job, preview, config.fcm);
      return { state: 'retry', code: 'not_configured' };
    } catch { return { state: 'retry', code: 'transport_error' }; }
  }
  private async apns(job: PushJob, preview: boolean, config: NonNullable<PushConfig['apns']>): Promise<PushResult> {
    const key = readFileSync(this.file(config.keyFile), 'utf8');
    const fingerprint = createHash('sha256').update(JSON.stringify(config)).update(key).digest('hex');
    if (!this.appleJwt || this.appleJwt.fingerprint !== fingerprint || this.appleJwt.expires <= Date.now()) {
      this.appleJwt = { fingerprint, token: jwt({ alg: 'ES256', kid: config.keyId }, { iss: config.teamId, iat: Math.floor(Date.now() / 1000) }, key, 'sha256'), expires: Date.now() + 45 * 60000 };
    }
    const n = job.notification;
    const payload = JSON.stringify({ aps: { alert: { title: preview ? n.title : 'Axis · 新通知', body: preview ? n.body : '打开 Axis 查看作业进展。' }, sound: 'default', 'thread-id': n.agentId ?? 'axis' }, notificationId: n.id, kind: n.kind, ownerId: n.ownerId, taskId: n.taskId, agentId: n.agentId, key: n.key });
    return new Promise(resolveResult => {
      const client = connect(job.device.environment === 'development' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
      let finished = false;
      const finish = (result: PushResult) => { if (finished) return; finished = true; clearTimeout(timer); client.destroy(); resolveResult(result); };
      const timer = setTimeout(() => finish({ state: 'retry', code: 'timeout' }), 10000);
      client.on('error', () => finish({ state: 'retry', code: 'connection' }));
      const request = client.request({ ':method': 'POST', ':path': `/3/device/${job.device.token}`, authorization: `bearer ${this.appleJwt!.token}`, 'apns-topic': config.topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(Math.floor(n.expiresAt / 1000)), 'apns-collapse-id': createHash('sha256').update(n.key).digest('hex'), 'content-type': 'application/json' });
      let status = 0, body = '';
      request.on('response', headers => { status = Number(headers[':status']); });
      request.on('data', chunk => { if (body.length < 4096) body += String(chunk); });
      request.on('error', () => finish({ state: 'retry', code: 'request' }));
      request.on('end', () => {
        let reason = ''; try { reason = JSON.parse(body).reason ?? ''; } catch { /* HTTP status still determines retry. */ }
        finish({ state: status === 200 ? 'sent' : status === 410 || ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(reason) ? 'invalid' : 'retry', code: `apns_${status}` });
      });
      request.end(payload);
    });
  }
  private async fcm(job: PushJob, preview: boolean, config: NonNullable<PushConfig['fcm']>): Promise<PushResult> {
    const raw = readFileSync(this.file(config.serviceAccountFile), 'utf8');
    const credentials = JSON.parse(raw) as { client_email: string; private_key: string; project_id: string };
    const fingerprint = createHash('sha256').update(raw).digest('hex');
    if (!this.oauth || this.oauth.fingerprint !== fingerprint || this.oauth.expires <= Date.now()) {
      const now = Math.floor(Date.now() / 1000);
      const assertion = jwt({ alg: 'RS256', typ: 'JWT' }, { iss: credentials.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }, credentials.private_key, 'RSA-SHA256');
      const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), signal: AbortSignal.timeout(10000) });
      const token = await response.json() as { access_token?: string; expires_in?: number };
      if (!response.ok || !token.access_token) return { state: 'retry', code: 'fcm_auth' };
      this.oauth = { fingerprint, token: token.access_token, expires: Date.now() + Math.max(60, (token.expires_in ?? 3600) - 60) * 1000 };
    }
    const n = job.notification;
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(credentials.project_id)}/messages:send`, { method: 'POST', headers: { Authorization: `Bearer ${this.oauth.token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000), body: JSON.stringify({ message: { token: job.device.token, notification: { title: preview ? n.title : 'Axis · 新通知', body: preview ? n.body : '打开 Axis 查看作业进展。' }, data: { notificationId: String(n.id), kind: n.kind, ownerId: n.ownerId, taskId: n.taskId ?? '', agentId: n.agentId ?? '', key: n.key }, android: { priority: 'HIGH', ttl: `${Math.max(0, Math.floor((n.expiresAt - Date.now()) / 1000))}s`, notification: { channel_id: 'axis-agent', tag: n.key } } } }) });
    if (response.ok) return { state: 'sent' };
    if (response.status === 401) this.oauth = undefined;
    const result = await response.json().catch(() => ({})) as { error?: { details?: { errorCode?: string }[] } };
    return { state: result.error?.details?.some(item => item.errorCode === 'UNREGISTERED') ? 'invalid' : 'retry', code: `fcm_${response.status}` };
  }
}
