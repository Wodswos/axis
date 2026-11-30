import type { Context, Hono } from 'hono';
import type { DB } from './db';
import { RateLimit } from './security';

// An explicit allowlist. No terminal, credentials, permission approvals, cleanup or account APIs.
export const executionRoutes = [
  ['get', '/api/workspace-profiles'], ['get', '/api/workspace-profiles/:id'],
  ['get', '/api/workspaces/:id'], ['post', '/api/workspaces/:id/preview'],
  ['get', '/api/workspace-environments/:id'],
  ['post', '/api/tasks/:taskId/workspace-launch'],
  ['get', '/api/agent-products'], ['get', '/api/agent-providers'],
  ['get', '/api/tasks/:taskId/agent-prompt'],
  ['get', '/api/tasks/:taskId/agents'], ['post', '/api/tasks/:taskId/agents'],
  ['get', '/api/agents/:id'], ['get', '/api/agents/:id/events'],
  ['get', '/api/agents/:id/conversation'], ['post', '/api/agents/:id/messages'],
] as const;

export function executionPaths(method: string, path: string) {
  return executionRoutes.some(([verb, route]) => verb === method && route === path) ? [path, path.replace('/api/', '/api/v1/')] : [path];
}

export function setupExecutionAccess(app: Hono, db: DB, currentUser: (c: Context) => string | null) {
  const identities = new WeakMap<Context, string>(), limit = new RateLimit(120, 60000);
  const routes = executionRoutes.map(([method, path]) => ({ method: method.toUpperCase(), path: new RegExp(`^${path.replace('/api/', '/api/v1/').replace(/:[^/]+/g, '[^/]+')}$`) }));
  app.use('/api/v1/*', async (c, next) => {
    if (!routes.some(route => route.method === c.req.method && route.path.test(c.req.path))) return next();
    const auth = c.req.header('Authorization') ?? '';
    const token = /^Bearer ctx_[a-f0-9]{64}$/i.test(auth) ? db.findApiToken(auth.slice(7)) : null;
    if (!token || !db.getUser(token.user_id)) return c.json({ error: '请提供有效的执行权限 Token' }, 401);
    if (token.permission !== 'execute') return c.json({ error: '此操作需要 execute Token；已有 read/write Token 不含执行权限' }, 403);
    if (c.req.header('X-Cortex-User') && c.req.header('X-Cortex-User') !== token.user_id) return c.json({ error: '账号不匹配' }, 409);
    if (!limit.allow(token.user_id)) { c.header('Retry-After', '60'); return c.json({ error: '执行接口请求过多' }, 429); }
    identities.set(c, token.user_id);
    await next();
    if (c.req.method !== 'GET' && c.res.ok) {
      const result = await c.res.clone().json() as { data: Record<string, unknown> };
      // Creation/dispatch acknowledges durable intent; runtime readiness is polled separately.
      const data = result.data;
      const resources = ['environment', 'agent'].filter(key => data?.[key]).map(key => ({ resource: key, ...pick(data[key]) }));
      if (!resources.length && data?.id) resources.push({ resource: c.req.path.endsWith('/messages') ? 'message' : 'agent', ...pick(data) });
      const headers = new Headers(c.res.headers); headers.delete('Content-Length');
      c.res = new Response(JSON.stringify({ ...result, change: { operation: `${c.req.method} ${c.req.path}`, outcome: c.req.path.endsWith('/preview') ? 'preview' : 'accepted', resources } }), { status: c.res.status, headers });
    }
  });
  return (c: Context) => c.req.path.startsWith('/api/v1/') ? identities.get(c) ?? null : currentUser(c);
}

function pick(value: unknown) {
  const row = value as Record<string, unknown>;
  return Object.fromEntries(['id', 'taskId', 'environmentId', 'state', 'name', 'directory', 'branch', 'requestId'].filter(key => row[key] !== undefined).map(key => [key, row[key]]));
}
