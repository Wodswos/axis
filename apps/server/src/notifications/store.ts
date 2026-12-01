import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { defaultNotificationPreferences, notificationQuiet, validateNotificationPreferences, type AppNotification, type NotificationPreferences, type AgentRun, type AgentEvent } from '../../../../packages/core/src/index';

export interface PushDevice { id: string; owner: string; provider: 'apns' | 'fcm'; token: string; environment: 'development' | 'production'; updatedAt: number }
export interface PushJob { notification: AppNotification; device: PushDevice; attempts: number }
export type NewNotification = Omit<AppNotification, 'id' | 'readAt'>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const decode = (row: Record<string, unknown>): AppNotification => ({ ...JSON.parse(String(row.payload)), id: Number(row.id), ...(row.read_at ? { readAt: Number(row.read_at) } : {}) });

export class NotificationStore {
  constructor(private sql: DatabaseSync) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, event_key TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, read_at INTEGER, UNIQUE(owner,event_key));
      CREATE INDEX IF NOT EXISTS notifications_owner ON notifications(owner,id);
      CREATE TABLE IF NOT EXISTS notification_preferences (owner TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_devices (id TEXT PRIMARY KEY, owner TEXT NOT NULL, provider TEXT NOT NULL, token TEXT NOT NULL, environment TEXT NOT NULL, session_hash TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(provider,token));
      CREATE TABLE IF NOT EXISTS notification_deliveries (notification_id INTEGER NOT NULL, device_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending', error TEXT, PRIMARY KEY(notification_id,device_id));
      CREATE INDEX IF NOT EXISTS notification_pending ON notification_deliveries(state,next_at);
    `);
  }
  atomic<T>(operation: () => T): T {
    this.sql.exec('SAVEPOINT notification_write');
    try { const value = operation(); this.sql.exec('RELEASE notification_write'); return value; }
    catch (error) { this.sql.exec('ROLLBACK TO notification_write; RELEASE notification_write'); throw error; }
  }
  preferences(owner: string): NotificationPreferences {
    const row = this.sql.prepare('SELECT payload FROM notification_preferences WHERE owner=?').get(owner);
    return row ? validateNotificationPreferences(JSON.parse(String(row.payload))) : defaultNotificationPreferences();
  }
  setPreferences(owner: string, value: unknown): NotificationPreferences {
    const preferences = validateNotificationPreferences(value);
    this.sql.prepare('INSERT INTO notification_preferences VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET payload=excluded.payload').run(owner, JSON.stringify(preferences));
    return preferences;
  }
  emit(value: NewNotification): AppNotification {
    return this.atomic(() => {
      const existing = this.sql.prepare('SELECT * FROM notifications WHERE owner=? AND event_key=?').get(value.ownerId, value.key);
      if (existing) return decode(existing);
      const payload = { ...value, title: value.title.slice(0, 200), body: value.body.slice(0, 500) };
      const result = this.sql.prepare('INSERT INTO notifications(owner,event_key,payload,created_at,expires_at) VALUES(?,?,?,?,?)').run(value.ownerId, value.key, JSON.stringify(payload), value.createdAt, value.expiresAt);
      const notification = { ...payload, id: Number(result.lastInsertRowid) };
      // Tasks are scheduled locally on mobile. Do not send a duplicate remote alert.
      if (value.kind !== 'task.reminder' && this.preferences(value.ownerId).categories[value.kind]) {
        this.sql.prepare(`INSERT INTO notification_deliveries(notification_id,device_id,next_at)
          SELECT ?,id,? FROM notification_devices WHERE owner=? AND updated_at>?`).run(notification.id, Date.now(), value.ownerId, Date.now() - 90 * 86400000);
      }
      return notification;
    });
  }
  list(owner: string, after?: number, before?: number) {
    const rows = after === undefined
      ? this.sql.prepare('SELECT * FROM notifications WHERE owner=? AND id<? ORDER BY id DESC LIMIT 101').all(owner, before ?? Number.MAX_SAFE_INTEGER)
      : this.sql.prepare('SELECT * FROM notifications WHERE owner=? AND id>? ORDER BY id LIMIT 101').all(owner, after);
    const items = rows.slice(0, 100).map(decode);
    const latest = Number(this.sql.prepare('SELECT MAX(id) AS n FROM notifications WHERE owner=?').get(owner)!.n ?? 0);
    const unread = Number(this.sql.prepare('SELECT COUNT(*) AS n FROM notifications WHERE owner=? AND read_at IS NULL').get(owner)!.n);
    return { items, unread, hasMore: rows.length > 100, cursor: after === undefined ? latest : items.at(-1)?.id ?? after };
  }
  read(owner: string, ids: number[] | 'all', through?: number) {
    if (ids === 'all') this.sql.prepare('UPDATE notifications SET read_at=? WHERE owner=? AND id<=? AND read_at IS NULL').run(Date.now(), owner, through ?? 0);
    else for (const id of ids) this.sql.prepare('UPDATE notifications SET read_at=? WHERE owner=? AND id=? AND read_at IS NULL').run(Date.now(), owner, id);
  }
  register(device: PushDevice, session: string) {
    this.atomic(() => {
      const old = this.sql.prepare('SELECT owner,token FROM notification_devices WHERE id=?').get(device.id);
      if (old && old.owner !== device.owner && old.token !== device.token) throw new Error('设备绑定不匹配');
      this.sql.prepare('DELETE FROM notification_deliveries WHERE device_id IN (SELECT id FROM notification_devices WHERE (id=? AND owner<>?) OR (provider=? AND token=? AND id<>?))').run(device.id, device.owner, device.provider, device.token, device.id);
      this.sql.prepare('DELETE FROM notification_devices WHERE provider=? AND token=? AND id<>?').run(device.provider, device.token, device.id);
      const count = Number(this.sql.prepare('SELECT COUNT(*) AS n FROM notification_devices WHERE owner=?').get(device.owner)!.n);
      if (!old && count >= 32) throw new Error('接收设备已达上限');
      this.sql.prepare('INSERT INTO notification_devices VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,provider=excluded.provider,token=excluded.token,environment=excluded.environment,session_hash=excluded.session_hash,updated_at=excluded.updated_at').run(device.id, device.owner, device.provider, device.token, device.environment, hash(session), device.updatedAt);
    });
  }
  unregister(owner: string, id: string) {
    this.atomic(() => {
      this.sql.prepare('DELETE FROM notification_deliveries WHERE device_id IN (SELECT id FROM notification_devices WHERE owner=? AND id=?)').run(owner, id);
      this.sql.prepare('DELETE FROM notification_devices WHERE owner=? AND id=?').run(owner, id);
    });
  }
  revokeSessions(sessions: string[]) {
    for (const session of sessions) {
      const devices = this.sql.prepare('SELECT owner,id FROM notification_devices WHERE session_hash=?').all(hash(session));
      for (const device of devices) this.unregister(String(device.owner), String(device.id));
    }
  }
  pending(now = Date.now()): PushJob[] {
    return this.sql.prepare(`SELECT n.*,d.id AS device_id,d.owner AS device_owner,d.provider,d.token,d.environment,d.updated_at,q.attempts
      FROM notification_deliveries q JOIN notifications n ON n.id=q.notification_id JOIN notification_devices d ON d.id=q.device_id AND d.owner=n.owner
      WHERE q.state='pending' AND q.next_at<=? LIMIT 50`).all(now).map(row => ({ notification: decode(row), device: { id: String(row.device_id), owner: String(row.device_owner), provider: row.provider as PushDevice['provider'], token: String(row.token), environment: row.environment as PushDevice['environment'], updatedAt: Number(row.updated_at) }, attempts: Number(row.attempts) }));
  }
  isCurrent(job: PushJob): boolean {
    const row = this.sql.prepare('SELECT token,owner FROM notification_devices WHERE id=?').get(job.device.id);
    return row?.owner === job.device.owner && row.token === job.device.token;
  }
  finish(job: PushJob, result: 'sent' | 'suppressed' | 'invalid' | 'retry', error = '', now = Date.now()) {
    if (!this.isCurrent(job)) return;
    if (result === 'invalid') { this.unregister(job.device.owner, job.device.id); return; }
    const attempts = job.attempts + 1;
    this.sql.prepare('UPDATE notification_deliveries SET attempts=?,next_at=?,state=?,error=? WHERE notification_id=? AND device_id=?').run(attempts, now + Math.min(3600000, 15000 * 2 ** Math.min(attempts, 8)), result === 'retry' && attempts < 12 ? 'pending' : result === 'retry' ? 'failed' : result, error.slice(0, 80), job.notification.id, job.device.id);
  }
  shouldSend(job: PushJob, now = Date.now()) {
    const prefs = this.preferences(job.device.owner);
    const row = this.sql.prepare('SELECT read_at FROM notifications WHERE id=? AND owner=?').get(job.notification.id, job.device.owner);
    return !!row && !row.read_at && job.notification.expiresAt > now && job.device.updatedAt > now - 90 * 86400000 && prefs.categories[job.notification.kind] && !notificationQuiet(prefs, now);
  }
  agentRun(owner: string, run: AgentRun) {
    if (!['completed', 'failed'].includes(run.state) || run.messageId.startsWith('bootstrap-')) return;
    const agent = this.agent(owner, run.agentId); if (!agent) return;
    this.emit({ ownerId: owner, key: `run:${run.id}:${run.state}`, kind: run.state === 'completed' ? 'agent.completed' : 'agent.failed', title: `${agent.name || 'Agent'} · ${run.state === 'completed' ? '作业完成' : '执行失败'}`, body: '打开会话查看结果与下一步。', taskId: agent.taskId, agentId: run.agentId, createdAt: run.updatedAt, expiresAt: run.updatedAt + 86400000 });
  }
  agentFailed(owner: string, agent: { id: string; taskId: string; name?: string; updatedAt: number; sessionGeneration?: number }) {
    const row = this.sql.prepare("SELECT payload FROM agent_runtime_records WHERE owner=? AND kind='run' AND agent_id=? ORDER BY updated_at DESC LIMIT 1").get(owner, agent.id);
    const run: AgentRun | undefined = row ? JSON.parse(String(row.payload)) : undefined;
    const runFailure = run && ['starting', 'running', 'waiting_input', 'failed'].includes(run.state);
    this.emit({ ownerId: owner, key: runFailure ? `run:${run.id}:failed` : `agent:${agent.id}:${agent.sessionGeneration ?? 0}:${agent.updatedAt}:failed`, kind: 'agent.failed', title: `${agent.name || 'Agent'} · 执行失败`, body: '请打开会话检查运行环境与执行结果。', taskId: agent.taskId, agentId: agent.id, createdAt: agent.updatedAt, expiresAt: agent.updatedAt + 86400000 });
  }
  agentEvent(owner: string, event: AgentEvent) {
    if (event.kind === 'permission' && event.data?.resolved === true && typeof event.data.permissionId === 'string') {
      this.sql.prepare('UPDATE notifications SET read_at=? WHERE owner=? AND event_key=?').run(Date.now(), owner, `input:${event.agentId}:${event.data.permissionId}`);
      return;
    }
    if (event.kind !== 'permission' || event.data?.resolved !== false || typeof event.data.permissionId !== 'string') return;
    const agent = this.agent(owner, event.agentId); if (!agent) return;
    this.emit({ ownerId: owner, key: `input:${event.agentId}:${event.data.permissionId}`, kind: 'agent.input', title: `${agent.name || 'Agent'} · 等待处理`, body: '有新的问题或授权请求，请打开会话处理。', taskId: agent.taskId, agentId: event.agentId, createdAt: event.createdAt, expiresAt: event.createdAt + 1800000 });
  }
  private agent(owner: string, id: string): { taskId: string; name?: string } | null {
    const row = this.sql.prepare('SELECT payload FROM agents WHERE user_id=? AND id=?').get(owner, id);
    return row ? JSON.parse(String(row.payload)) : null;
  }
  prune(now = Date.now()) {
    // Retain occurrence identities longer than the scheduler catch-up window.
    this.sql.prepare('DELETE FROM notification_deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE created_at<?)').run(now - 90 * 86400000);
    this.sql.prepare('DELETE FROM notifications WHERE created_at<?').run(now - 90 * 86400000);
  }
}
