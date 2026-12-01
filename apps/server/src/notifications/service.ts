import type { Hono, Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { DB } from '../db';
import { planTaskNotifications, type Task } from '../../../../packages/core/src/index';
import { PushTransport } from './push';
import { RateLimit } from '../security';

export function setupNotifications(app: Hono, db: DB, currentUser: (c: Context) => string | null, tasks: () => { owner: string; tasks: Task[] }[], dataDir: string) {
  const store = db.notifications, transport = new PushTransport(dataDir), limit = new RateLimit(240, 60000);
  const handle = (operation: (c: Context, owner: string) => unknown | Promise<unknown>) => async (c: Context) => {
    const owner = currentUser(c); if (!owner) return c.json({ error: '请先登录' }, 401);
    if (!limit.allow(owner)) return c.json({ error: '通知请求过多，请稍后重试' }, 429);
    try { return c.json({ data: await operation(c, owner) }); }
    catch (error) { return c.json({ error: error instanceof TypeError ? '通知参数无效' : error instanceof Error ? error.message : '通知操作失败' }, 400); }
  };
  const cursor = (value: unknown): number | undefined => {
    if (value === undefined) return undefined;
    const parsed = Number(value); if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('通知游标无效'); return parsed;
  };
  app.get('/api/notifications', handle((c, owner) => store.list(owner, cursor(c.req.query('after')), cursor(c.req.query('before')))));
  app.post('/api/notifications/read', handle(async (c, owner) => {
    const body = await c.req.json();
    if (body.ids === 'all') { const through = cursor(body.through); if (through === undefined) throw new Error('请提供已查看的通知游标'); store.read(owner, 'all', through); }
    else { if (!Array.isArray(body.ids) || body.ids.length > 100 || body.ids.some((id: unknown) => !Number.isSafeInteger(id) || Number(id) <= 0)) throw new Error('通知 ID 无效'); store.read(owner, body.ids); }
    return { ok: true };
  }));
  app.get('/api/notifications/preferences', handle((_c, owner) => store.preferences(owner)));
  app.put('/api/notifications/preferences', handle(async (c, owner) => store.setPreferences(owner, await c.req.json())));
  app.get('/api/notifications/status', handle(() => ({ ...transport.status(), desktop: 'resident', webPush: false })));
  app.put('/api/notifications/devices/:id', handle(async (c, owner) => {
    const id = c.req.param('id')!, body = await c.req.json();
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(id) || !['apns', 'fcm'].includes(body.provider) || typeof body.token !== 'string' || body.token.length > 4096 || body.token.length < 16 || !/^[A-Za-z0-9_:\-]+$/.test(body.token) || body.provider === 'apns' && !/^[a-f0-9]{64,256}$/i.test(body.token) || !['development', 'production'].includes(body.environment)) throw new Error('推送设备参数无效');
    const session = getCookie(c, 'cortex_session'); if (!session || db.getSession(session)?.user_id !== owner) throw new Error('请使用本设备的有效登录会话');
    store.register({ id, owner, provider: body.provider, token: body.token, environment: body.environment, updatedAt: Date.now() }, session);
    return { ok: true };
  }));
  app.delete('/api/notifications/devices/:id', handle((c, owner) => { store.unregister(owner, c.req.param('id')!); return { ok: true }; }));
  let running = false, closed = false, lastPrune = 0;
  const tick = async () => {
    if (running || closed) return;
    running = true;
    try {
      const now = Date.now();
      for (const { owner, tasks: values } of tasks()) for (const plan of planTaskNotifications(owner, values)) {
        if (plan.at > now || plan.at < now - 86400000) continue;
        store.emit({ ownerId: owner, key: plan.key, kind: 'task.reminder', title: plan.title, body: plan.body, taskId: plan.taskId, createdAt: plan.at, expiresAt: plan.at + 3600000 });
      }
      const jobs = store.pending();
      // Small batches keep shutdown bounded and one unreachable provider from blocking all devices.
      for (let index = 0; index < jobs.length && !closed; index += 5) await Promise.all(jobs.slice(index, index + 5).map(async job => {
        if (closed || !store.isCurrent(job)) return;
        if (!store.shouldSend(job)) { store.finish(job, 'suppressed'); return; }
        const result = await transport.send(job, store.preferences(job.device.owner).preview);
        if (!closed) store.finish(job, result.state, result.code);
      }));
      if (!closed && now - lastPrune > 3600000) { store.prune(now); lastPrune = now; }
    } catch { console.warn('Notification worker will retry after a processing error.'); }
    finally { running = false; }
  };
  const timer = setInterval(() => { void tick(); }, 10000); timer.unref();
  return { tick, close() { closed = true; clearInterval(timer); } };
}
