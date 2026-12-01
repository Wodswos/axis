import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DB } from '../src/db';
import { setupNotifications } from '../src/notifications/service';
import { PushTransport } from '../src/notifications/push';
import { defaultNotificationPreferences, type AgentMessage, type Task } from '../../../packages/core/src/index';

let dir: string, db: DB, owner: string, other: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'axis-notifications-')); db = new DB(dir); owner = db.createUser('alice', 'hash', 'salt', true).id; other = db.createUser('bob', 'hash', 'salt', false).id; });
afterEach(() => { vi.restoreAllMocks(); db.close(); rmSync(dir, { recursive: true, force: true }); });
const notification = (ownerId: string, key = 'event') => ({ ownerId, key, kind: 'agent.completed' as const, title: '完成', body: '查看结果', createdAt: Date.now(), expiresAt: Date.now() + 3600000 });
function device(id = 'device-1234567890', token = 'a'.repeat(64), user = owner) { const session = db.createSession(user); db.notifications.register({ id, owner: user, provider: 'apns', token, environment: 'development', updatedAt: Date.now() }, session); return session; }

it('atomically persists an event and one delivery per device; replays and other accounts are isolated', () => {
  device(); device('device-0987654321', 'b'.repeat(64));
  const first = db.notifications.emit(notification(owner));
  expect(db.notifications.emit(notification(owner)).id).toBe(first.id);
  expect(db.notifications.pending()).toHaveLength(2);
  expect(db.notifications.list(other).items).toEqual([]);
  db.notifications.read(other, [first.id]); expect(db.notifications.list(owner).unread).toBe(1);
  expect(() => db.transaction(() => { db.notifications.emit(notification(owner, 'rollback')); throw new Error('rollback'); })).toThrow('rollback');
  expect(db.notifications.list(owner).items).toHaveLength(1);
  expect(db.notifications.pending()).toHaveLength(2);
});
it('revokes queued deliveries on logout and token reassignment without notifying another account', () => {
  const session = device(); db.notifications.emit(notification(owner)); const job = db.notifications.pending()[0];
  device('another-installation', 'a'.repeat(64), other);
  expect(db.notifications.isCurrent(job)).toBe(false); expect(db.notifications.pending()).toEqual([]);
  const otherSession = device('another-installation', 'a'.repeat(64), other); db.notifications.emit(notification(other));
  db.notifications.revokeSessions([session]); expect(db.notifications.pending()).toHaveLength(1);
  db.notifications.revokeSessions([otherSession]); expect(db.notifications.pending()).toEqual([]);
});
it('persists attempts across restart, invalidates dead tokens and suppresses read or quiet alerts', () => {
  device(); const notice = db.notifications.emit(notification(owner)); let job = db.notifications.pending()[0];
  db.notifications.finish(job, 'retry', 'timeout'); expect(db.notifications.pending()).toEqual([]);
  db.close(); db = new DB(dir); job = db.notifications.pending(Date.now() + 60000)[0]; expect(job.attempts).toBe(1);
  db.notifications.setPreferences(owner, { ...defaultNotificationPreferences(), quietStart: '00:00', quietEnd: '23:59', timeZone: 'UTC' });
  expect(db.notifications.shouldSend(job, Date.parse('2026-12-01T12:00:00Z'))).toBe(false);
  db.notifications.read(owner, [notice.id]); expect(db.notifications.shouldSend(job)).toBe(false);
  db.notifications.finish(job, 'invalid'); expect(db.notifications.pending(Date.now() + 60000)).toEqual([]);
});
it('projects completed runs, permission requests and reports using stable identities and rolls back with the run', () => {
  const agent = { id: 'agent', taskId: 'task', state: 'running', updatedAt: Date.now(), name: 'Coder' }; db.saveAgentRecord(owner, agent);
  const message = { id: 'run', agentId: agent.id, createdAt: Date.now(), updatedAt: Date.now() } as AgentMessage;
  db.agentRuntime.enqueue(owner, message, 1);
  expect(() => db.transaction(() => { db.agentRuntime.runState(owner, 'run', 'completed'); throw new Error('rollback'); })).toThrow();
  expect(db.notifications.list(owner).items).toEqual([]);
  db.agentRuntime.runState(owner, 'run', 'completed'); db.agentRuntime.runState(owner, 'run', 'completed');
  const event = { agentId: agent.id, kind: 'permission', text: '请授权', data: { permissionId: 'permission', resolved: false }, createdAt: Date.now() };
  db.appendAgentEvent(owner, event); db.appendAgentEvent(owner, event);
  db.saveAgentReport(owner, { id: 'report', agentId: agent.id, taskId: 'task', createdAt: Date.now() });
  expect(db.notifications.list(owner).items.map(n => n.kind).sort()).toEqual(['agent.completed', 'agent.input', 'agent.stage']);
  db.appendAgentEvent(owner, { ...event, data: { ...event.data, resolved: true } });
  expect(db.notifications.list(owner).unread).toBe(2);
});
it('does not remote-push locally scheduled Task alerts or disabled categories', () => {
  device(); db.notifications.emit({ ...notification(owner), kind: 'task.reminder' });
  const prefs = defaultNotificationPreferences(); prefs.categories['agent.completed'] = false; db.notifications.setPreferences(owner, prefs);
  db.notifications.emit(notification(owner, 'disabled'));
  expect(db.notifications.pending()).toEqual([]); expect(db.notifications.list(owner).unread).toBe(2);
});
it('authenticates HTTP APIs and catches up persisted Task reminders once without modifying tasks', async () => {
  const app = new Hono();
  const task = { id: 'task', title: 'Due', kind: 'todo', status: 'todo', reminders: [{ id: 'reminder', kind: 'absolute', at: Date.now() - 1000 }] } as Task;
  const service = setupNotifications(app, db, c => c.req.header('Test-User') ?? null, () => [{ owner, tasks: [task] }], dir);
  try {
    expect((await app.request('/api/notifications')).status).toBe(401);
    await service.tick(); await service.tick(); expect(db.notifications.list(owner).items).toHaveLength(1); expect(task.status).toBe('todo');
    const response = await app.request('/api/notifications', { headers: { 'Test-User': other } }); expect((await response.json() as { data: { items: unknown[] } }).data.items).toEqual([]);
    expect((await app.request('/api/notifications?after=NaN', { headers: { 'Test-User': owner } })).status).toBe(400);
    const status = await app.request('/api/notifications/status', { headers: { 'Test-User': owner } }); expect((await status.json() as { data: { apns: boolean } }).data.apns).toBe(false);
    expect((await app.request('/api/notifications/devices/device-1234567890', { method: 'PUT', headers: { 'Test-User': owner, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'apns', token: 'a'.repeat(64), environment: 'development' }) })).status).toBe(400);
  } finally { service.close(); }
});
it('worker retries failures and records delivery only after provider acceptance', async () => {
  const send = vi.spyOn(PushTransport.prototype, 'send').mockResolvedValue({ state: 'retry', code: 'unavailable' });
  device(); db.notifications.emit(notification(owner));
  const app = new Hono(), service = setupNotifications(app, db, () => owner, () => [], dir);
  try { await service.tick(); expect(send).toHaveBeenCalledOnce(); expect(db.notifications.pending()).toEqual([]); expect(db.notifications.pending(Date.now() + 60000)[0].attempts).toBe(1); }
  finally { service.close(); }
});
