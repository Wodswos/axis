import { afterAll, beforeAll, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as protocol from 'y-protocols/sync';
import { encodeFrame, decodeFrame } from '../../../packages/crdt/src/framing';

let child: ChildProcess, dir: string, base: string;
let cookie: string, otherCookie: string, token: string, readToken: string, otherToken: string, userId: string;
const sockets: WebSocket[] = [];
const todo = { parentId: null, priority: 'P1', dueAt: 1796205600000 };
let diagnostic = '';
async function start() {
  const require = createRequire(import.meta.url);
  child = spawn(process.execPath, ['--import', require.resolve('tsx/esm'), fileURLToPath(new URL('../src/index.ts', import.meta.url))], { env: { ...process.env, PORT: '0', NODE_ENV: 'test', COOKIE_SECURE: 'false', PUBLIC_ORIGIN: '', DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr!.on('data', bytes => { diagnostic += bytes; });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(diagnostic)), 10000);
    child.stdout!.on('data', bytes => { const match = /Axis server on :(\d+)/.exec(String(bytes)); if (match) { base = `http://127.0.0.1:${match[1]}`; clearTimeout(timeout); resolve(); } });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error(diagnostic)); });
  });
}
async function stop() { if (child?.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); } }
function request(path: string, method = 'GET', data?: unknown, auth = token, headers: Record<string, string> = {}) {
  return fetch(base + path, { method, headers: { ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
}
async function value(path: string, method = 'GET', body?: unknown, auth = token) {
  const response = await request(path, method, body, auth); expect(response.ok, await response.clone().text()).toBe(true);
  return (await response.json() as { data: any }).data;
}
async function createToken(cookieValue: string, permission: 'read' | 'write' | 'execute') {
  const response = await request('/api/tokens', 'POST', { name: 'fixture', permission, expiresInDays: 90 }, '', { Cookie: cookieValue });
  expect(response.status).toBe(201); return await response.json() as { token: string; data: { id: string } };
}
async function device(name: 'tasks' | 'root') {
  const ticket = await request(`/api/auth/ticket?userId=${userId}`, 'GET', undefined, '', { Cookie: cookie }).then(response => response.json()) as { ticket: string };
  const ws = new WebSocket(base.replace('http:', 'ws:') + `/api/sync?ticket=${ticket.ticket}`); sockets.push(ws);
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const doc = new Y.Doc();
  ws.on('message', bytes => {
    const frame = decodeFrame(new Uint8Array(bytes as Buffer)); if (!frame || frame.docId !== name) return;
    const reply = encoding.createEncoder(); protocol.readSyncMessage(decoding.createDecoder(frame.payload), reply, doc, 'remote');
    const out = encoding.toUint8Array(reply); if (out.length > 1) ws.send(encodeFrame(name, out));
  });
  doc.on('update', (update, origin) => { if (origin === 'remote') return; const encoder = encoding.createEncoder(); protocol.writeUpdate(encoder, update); ws.send(encodeFrame(name, encoding.toUint8Array(encoder))); });
  const encoder = encoding.createEncoder(); protocol.writeSyncStep1(encoder, doc); ws.send(encodeFrame(name, encoding.toUint8Array(encoder)));
  return { ws, doc };
}
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'axis-rest-')); await start();
  const first = await request('/api/auth/register', 'POST', { username: 'api_alice', password: 'fixture-password' }, '');
  cookie = first.headers.get('set-cookie')!.split(';')[0]!; userId = (await first.json() as { id: string }).id;
  const invite = await request('/api/invites', 'POST', {}, '', { Cookie: cookie }).then(response => response.json()) as { code: string };
  const second = await request('/api/auth/register', 'POST', { username: 'api_bob', password: 'fixture-password', inviteCode: invite.code }, '');
  otherCookie = second.headers.get('set-cookie')!.split(';')[0]!;
  token = (await createToken(cookie, 'write')).token; readToken = (await createToken(cookie, 'read')).token; otherToken = (await createToken(otherCookie, 'write')).token;
}, 15000);
afterAll(async () => { for (const ws of sockets) ws.terminate(); await stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

it('requires account-issued tokens, enforces permissions and origin, protects token secrets and revocation', async () => {
  expect((await request('/api/v1/tasks', 'GET', undefined, '')).status).toBe(401);
  expect((await request('/api/v1/tasks', 'GET', undefined, '', { Cookie: cookie })).status).toBe(401);
  expect((await request('/api/v1/tasks', 'POST', { title: 'forbidden' }, readToken)).status).toBe(403);
  expect((await request('/api/v1/tasks', 'GET', undefined, readToken)).status).toBe(200);
  expect((await request('/api/tokens', 'GET')).status).toBe(401);
  expect((await request('/api/servers', 'GET')).status).toBe(401);
  expect((await request('/api/v1/tasks', 'GET', undefined, token, { Origin: 'https://foreign.invalid' })).status).toBe(403);
  const created = await createToken(cookie, 'read');
  const metadata = await request('/api/tokens', 'GET', undefined, '', { Cookie: cookie }).then(response => response.text());
  expect(metadata).not.toContain('token_hash'); expect(metadata).not.toContain(created.token);
  expect((await request(`/api/tokens/${created.data.id}`, 'DELETE', undefined, '', { Cookie: otherCookie })).status).toBe(404);
  expect((await request(`/api/tokens/${created.data.id}`, 'DELETE', undefined, '', { Cookie: cookie })).status).toBe(200);
  expect((await request('/api/v1/tasks', 'GET', undefined, created.token)).status).toBe(401);
  expect(readFileSync(join(dir, 'cortex.db')).includes(Buffer.from(created.token))).toBe(false);
});
it('creates project trees, filters descendants, rejects cycles/unknown fields and restores soft-deleted subtrees', async () => {
  const project = await value('/api/v1/projects', 'POST', { title: 'API project' });
  expect(project).toMatchObject({ parentId: null, kind: 'node', project: true });
  const task = await value('/api/v1/tasks', 'POST', { ...todo, title: 'Parent', parentId: project.id, priority: 'P1' });
  const childTask = await value('/api/v1/tasks', 'POST', { ...todo, title: 'Child', parentId: task.id });
  expect(await value(`/api/v1/tasks?projectId=${project.id}`)).toHaveLength(2);
  expect((await request(`/api/v1/tasks/${task.id}`, 'PATCH', { parentId: childTask.id })).status).toBe(400);
  expect((await request(`/api/v1/projects/${project.id}`, 'PATCH', { parentId: childTask.id })).status).toBe(400);
  expect((await request('/api/v1/tasks', 'POST', { title: 'bad', ownerId: 'foreign' })).status).toBe(400);
  expect((await request('/api/v1/tasks', 'POST', { title: 'bad', startAt: 200, dueAt: 100 })).status).toBe(400);
  expect(await value('/api/v1/tasks?q=bad')).toHaveLength(0);
  expect((await request(`/api/v1/tasks/${task.id}`, 'PATCH', { notes: 'leaked' }, otherToken)).status).toBe(404);
  expect((await request('/api/v1/tasks', 'POST', { ...todo, title: 'bad parent', parentId: project.id }, otherToken)).status).toBe(404);
  expect((await request(`/api/v1/tasks?projectId=${project.id}`, 'GET', undefined, otherToken)).status).toBe(404);
  const current = await request(`/api/v1/tasks/${task.id}`);
  expect((await request(`/api/v1/tasks/${task.id}/close`, 'POST', { status: 'done', summary: 'completed by Agent', document: { title: '交付', notes: '验证完成' } }, token, { 'If-Match': current.headers.get('etag')! })).status).toBe(200);
  expect(await value(`/api/v1/tasks/${task.id}`)).toMatchObject({ status: 'done', completedAt: expect.any(Number) });
  await value(`/api/v1/projects/${project.id}`, 'DELETE');
  expect((await request(`/api/v1/tasks/${childTask.id}`)).status).toBe(404);
  expect(await value(`/api/v1/tasks/${childTask.id}?includeDeleted=true`)).toMatchObject({ deletedAt: expect.any(Number) });
  await value(`/api/v1/projects/${project.id}/restore`, 'POST');
  expect(await value(`/api/v1/tasks/${childTask.id}`)).toMatchObject({ deletedAt: null });
});
it('keeps standalone text nodes addressable through the task API after creation and type changes', async () => {
  const text = await value('/api/v1/tasks', 'POST', { title: 'Recorded result', kind: 'node', notes: '42' });
  expect(text).toMatchObject({ kind: 'node', project: false, parentId: null, status: 'todo', notes: '42' });
  expect(await value(`/api/v1/tasks/${text.id}`)).toMatchObject({ id: text.id, notes: '42' });
  expect((await request(`/api/v1/projects/${text.id}`)).status).toBe(404);
  const task = await value('/api/v1/tasks', 'POST', { ...todo, title: 'Convert me', status: 'todo' });
  await value(`/api/v1/tasks/${task.id}`, 'PATCH', { kind: 'node', notes: 'leaf content' });
  expect(await value(`/api/v1/tasks/${task.id}`)).toMatchObject({ kind: 'node', project: false, parentId: null, notes: 'leaf content' });
  await value(`/api/v1/tasks/${task.id}`, 'PATCH', { kind: 'todo', priority: 'P1', dueAt: todo.dueAt });
  expect(await value(`/api/v1/tasks/${task.id}`)).toMatchObject({ kind: 'todo', notes: 'leaf content' });
});

it('prevents repeated creation/check-in via durable idempotency and detects stale conditional writes', async () => {
  const headers = { 'Idempotency-Key': 'create-once' };
  const first = await request('/api/v1/habits', 'POST', { name: 'twice', targetPerDay: 2, reminderTimes: ['20:00', '08:00'] }, token, headers);
  const habit = (await first.json() as { data: any }).data;
  const second = await request('/api/v1/habits', 'POST', { name: 'twice', targetPerDay: 2, reminderTimes: ['20:00', '08:00'] }, token, headers);
  expect(second.headers.get('Idempotency-Replayed')).toBe('true'); expect((await second.json() as { data: any }).data.id).toBe(habit.id);
  expect((await request('/api/v1/habits', 'POST', { name: 'different' }, token, headers)).status).toBe(409);
  const check = () => request(`/api/v1/habits/${habit.id}/check-ins`, 'POST', { date: '2026-11-04', delta: 1 }, token, { 'Idempotency-Key': 'check-once' });
  expect((await (await check()).json() as { data: any }).data.count).toBe(1);
  expect((await (await check()).json() as { data: any }).data.count).toBe(1);
  expect(await value(`/api/v1/habits/${habit.id}/check-ins?date=2026-11-04`)).toMatchObject([{ count: 1 }]);
  expect((await request(`/api/v1/habits/${habit.id}/check-ins`, 'POST', { date: '2026-02-30' })).status).toBe(400);
  const before = await request(`/api/v1/habits/${habit.id}`), version = before.headers.get('etag')!;
  await value(`/api/v1/habits/${habit.id}`, 'PATCH', { name: 'updated remotely' });
  expect((await request(`/api/v1/habits/${habit.id}`, 'PATCH', { name: 'stale' }, token, { 'If-Match': version })).status).toBe(412);
  expect(await value(`/api/v1/habits/${habit.id}`)).toMatchObject({ name: 'updated remotely', reminderTimes: ['08:00', '20:00'] });
  await value(`/api/v1/habits/${habit.id}`, 'DELETE'); await value(`/api/v1/habits/${habit.id}/restore`, 'POST');
  expect(await value(`/api/v1/habits/${habit.id}/check-ins?date=2026-11-04`)).toMatchObject([{ count: 1 }]);
});
it('shares live Yjs state bidirectionally without overwriting unrelated online edits', async () => {
  const task = await value('/api/v1/tasks', 'POST', { ...todo, title: 'Before', status: 'todo' });
  const online = await device('tasks');
  await expect.poll(() => (online.doc.getMap('items').get(task.id) as Y.Map<unknown> | undefined)?.get('title')).toBe('Before');
  const item = online.doc.getMap('items').get(task.id) as Y.Map<unknown>;
  item.set('notes', 'not flushed to DB yet');
  await expect.poll(() => value(`/api/v1/tasks/${task.id}`).then(value => value.notes)).toBe('not flushed to DB yet');
  await value(`/api/v1/tasks/${task.id}`, 'PATCH', { title: 'Agent changed title' });
  await expect.poll(() => item.get('title')).toBe('Agent changed title');
  expect(item.get('notes')).toBe('not flushed to DB yet');
  item.set('notes', 'second browser edit');
  await expect.poll(() => value(`/api/v1/tasks/${task.id}`).then(value => value.notes)).toBe('second browser edit');
  expect((await request(`/api/v1/tasks/${task.id}`, 'GET', undefined, otherToken)).status).toBe(404);
});
it('creates, edits, completes and deletes reviews with live root sync and explicit timezone validation', async () => {
  const online = await device('root');
  const id = 'daily_2026-10-01';
  await value(`/api/v1/reviews/${id}`, 'PUT', { highlights: '已完成接口设计', plan: '推进 API', friction: '依赖不清', resolution: '先定义接口', nextSteps: '补齐测试' });
  await expect.poll(() => online.doc.getMap('reviewFields').get(`${id}/resolution`)).toBe('先定义接口');
  await expect.poll(() => online.doc.getMap('reviewFields').get(`${id}/plan`)).toBe('推进 API');
  expect((await request(`/api/v1/reviews/${id}`, 'GET', undefined, otherToken)).status).toBe(404);
  expect((await request('/api/v1/reviews/daily_2026-02-30', 'PUT', {})).status).toBe(400);
  expect((await request(`/api/v1/reviews/${id}/complete`, 'POST', {})).status).toBe(400);
  const complete = await value(`/api/v1/reviews/${id}/complete`, 'POST', { timeZone: 'Asia/Shanghai' });
  expect(complete.completedAt).toBeGreaterThan(0); expect(complete.facts).toMatchObject({ completed: [], planned: [], pending: [], focusMin: 0 });
  await value(`/api/v1/reviews/${id}`, 'PATCH', { nextSteps: '继续实现' });
  expect(await value(`/api/v1/reviews/${id}`)).toMatchObject({ completedAt: null, highlights: '已完成接口设计', plan: '推进 API', resolution: '先定义接口' });
  await value(`/api/v1/reviews/${id}`, 'DELETE');
  expect((await request(`/api/v1/reviews/${id}`)).status).toBe(404);
  await expect.poll(() => online.doc.getMap('reviewFields').has(`${id}/kind`)).toBe(false);
});
it('publishes self-contained Swagger/OpenAPI with resolvable schemas and correct authentication', async () => {
  const response = await request('/api/openapi.json', 'GET', undefined, ''); expect(response.status).toBe(200);
  const spec = await response.json() as any; expect(spec.openapi).toBe('3.0.3');
  for (const path of ['/api/workspace-profiles', '/api/tasks/{taskId}/workspace-launch', '/api/kubernetes-connections', '/api/agents/{id}/events', '/api/agent-context/{id}/reports']) expect(spec.paths[path]).toBeTruthy();
  expect(spec.paths['/api/agent-context/{id}/reports'].post.security).toEqual([{ agentBearer: [] }]);
  expect(spec.paths['/api/workspaces/{id}/instructions'].post.security).toEqual([{ browserSession: [] }]);
  expect(spec.paths['/api/v1/habits/{id}/check-ins'].post).toBeTruthy();
  expect(spec.security).toEqual([{ bearerAuth: [] }]);
  const walk = (value: any) => { if (!value || typeof value !== 'object') return; if (value.$ref) { let target = spec; for (const part of value.$ref.slice(2).split('/')) target = target?.[part]; expect(target).toBeTruthy(); } for (const item of Object.values(value)) walk(item); }; walk(spec);
  const html = await request('/api/docs', 'GET', undefined, '').then(response => response.text());
  expect(html).toContain('/api/docs/swagger-ui-bundle.js'); expect(html).toContain('persistAuthorization:false'); expect(html).not.toContain('unpkg');
  expect((await request('/api/v1/not-a-resource')).status).toBe(404);
});
it('keeps execution workspace routes behind account-scoped browser sessions', async () => {
  const project = await value('/api/v1/projects', 'POST', { title: 'workspace-fixture' });
  const node = await value('/api/v1/tasks', 'POST', { title: 'content record', kind: 'node', parentId: project.id });
  const path = `/api/workspaces/${node.id}`;
  expect((await request(path, 'GET', undefined, '')).status).toBe(401);
  expect((await request(path)).status).toBe(401);
  expect((await request(path, 'GET', undefined, '', { Cookie: otherCookie })).status).toBe(404);
  const browser = (suffix = '', method = 'GET', data?: unknown) => request(path + suffix, method, data, '', { Cookie: cookie, 'X-Cortex-User': userId });
  expect(await browser().then(response => response.json())).toMatchObject({ data: { workspace: { configured: false, disabled: false }, environments: [], instructions: [] } });
  expect((await browser('/environments', 'POST', { requestId: 'missing-config' })).status).toBe(400);
  const config = { runtime: 'ssh', serverId: 'other-account-host', image: '', repository: '', ref: '', directory: '', session: '', agentCommand: '', context: '', namespace: 'default', secretRef: '', imagePullSecret: '' };
  expect((await browser('/environments', 'POST', { requestId: 'missing-host', config })).status).toBe(404);
  expect((await request('/api/workspace-environments/missing/panes', 'GET', undefined, '', { Cookie: cookie })).status).toBe(404);
  const online = await device('root');
  online.doc.getMap('workspaceFields').set(`${node.id}/mode`, 'disabled');
  await expect.poll(async () => (await browser().then(response => response.json()) as any).data.workspace.disabled).toBe(true);
  expect((await browser('/discover', 'POST', { config })).status).toBe(400);
  await value(`/api/v1/projects/${project.id}`, 'DELETE');
  expect((await browser()).status).toBe(404);
});
it('publishes the canonical Agent guide anonymously and keeps documentation links discoverable', async () => {
  const source = readFileSync(new URL('../../../docs/skills/axis-api/SKILL.md', import.meta.url), 'utf8');
  for (const path of ['/api/guide.md', '/api/skill.md']) {
    const response = await request(path, 'GET', undefined, '');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(path === '/api/guide.md' ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(path === '/api/skill.md' ? 'attachment; filename="SKILL.md"' : null);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const document = await response.text();
    expect(document).toBe(source);
    expect(document).not.toContain(token);
    expect(document).not.toContain(cookie);
  }
  for (const name of ['tasks', 'execution', 'bound-agent', 'feedback', 'habits-reviews']) {
    const response = await request(`/api/references/${name}.md`, 'GET', undefined, '');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(readFileSync(new URL(`../../../docs/skills/axis-api/references/${name}.md`, import.meta.url), 'utf8'));
  }
  const html = await request('/api/docs', 'GET', undefined, '').then(response => response.text());
  expect(html).toContain('href="/api/guide.md"');
  expect(html).toContain('href="/api/skill.md"');
  const spec = await request('/api/openapi.json', 'GET', undefined, '').then(response => response.json()) as any;
  expect(spec.info.description).toContain('/api/guide.md');
  expect((await request('/api/guide.md/credentials.key', 'GET', undefined, '')).status).toBe(404);
  expect((await request('/api/v1/tasks', 'GET', undefined, '')).status).toBe(401);
});
it('requires explicit TODO placement, priority and milliseconds without persisting invalid tasks', async () => {
  for (const field of ['parentId', 'priority', 'dueAt']) {
    const body: Record<string, unknown> = { ...todo, title: 'invalid-policy' }; delete body[field];
    expect((await request('/api/v1/tasks', 'POST', body)).status).toBe(400);
  }
  for (const dueAt of [null, 1796205600, -1, 'tomorrow']) expect((await request('/api/v1/tasks', 'POST', { ...todo, dueAt, title: 'invalid-policy' })).status).toBe(400);
  expect(await value('/api/v1/tasks?q=invalid-policy')).toHaveLength(0);
  expect((await request('/api/v1/tasks', 'POST', { ...todo, title: 'invalid-policy', status: 'done' })).status).toBe(400);
});
it('returns scoped compact context and exact mutation receipts, including cascades and no-ops', async () => {
  const root = await value('/api/v1/projects', 'POST', { title: '定位项目' });
  const parent = await value('/api/v1/tasks', 'POST', { kind: 'node', title: '分组', parentId: root.id });
  const first = await request('/api/v1/tasks', 'POST', { ...todo, parentId: parent.id, title: '同名工作', notes: '正文'.repeat(300) });
  const created = await first.json() as any;
  expect(created.change).toMatchObject({ changedCount: 1, outcome: 'applied' });
  expect(created.change.changes[0].path.map((node: any) => node.title)).toEqual(['定位项目', '分组', '同名工作']);
  expect(created.change.changes[0].fields.notes.after).toMatchObject({ characters: 600, sha256: expect.any(String) });
  await value('/api/v1/tasks', 'POST', { ...todo, parentId: parent.id, title: '同名工作' });
  const overview = await value('/api/v1/context?limit=1');
  expect(overview.roots.data).toHaveLength(1); expect(overview.roots.total).toBeGreaterThan(1);
  expect(overview.roots.data[0]).not.toHaveProperty('notes');
  const context = await value(`/api/v1/tasks/${parent.id}/context?limit=1&offset=1`);
  expect(context.children).toMatchObject({ total: 2, limit: 1, offset: 1 });
  expect(context.children.data).toHaveLength(1);
  expect(await value(`/api/v1/tasks?parentId=${parent.id}`)).toHaveLength(2);
  expect((await request(`/api/v1/tasks/${parent.id}/context`, 'GET', undefined, otherToken)).status).toBe(404);
  const patched = await request(`/api/v1/tasks/${created.data.id}`, 'PATCH', { priority: 'P0' }).then(r => r.json()) as any;
  expect(patched.change.changes[0].fields.priority).toEqual({ before: 'P1', after: 'P0' });
  const noop = await request(`/api/v1/tasks/${created.data.id}`, 'PATCH', { priority: 'P0' }).then(r => r.json()) as any;
  expect(noop.change.changedCount).toBe(0);
  const deleted = await request(`/api/v1/tasks/${parent.id}`, 'DELETE').then(r => r.json()) as any;
  expect(deleted.change.changedCount).toBe(3);
});
it('atomically delivers a document and closes the TODO, rejects stale edits and replays one receipt', async () => {
  const task = await value('/api/v1/tasks', 'POST', { ...todo, title: '交付任务', notes: '保留原说明' });
  const path = `/api/v1/tasks/${task.id}`, body = { status: 'done', summary: '完成实现', document: { title: '交付记录', notes: '结果、取舍、验证、遗留事项' } };
  const old = (await request(path)).headers.get('etag')!;
  await value(path, 'PATCH', { notes: '用户最新说明' });
  expect((await request(path, 'PATCH', { status: 'done' })).status).toBe(409);
  expect((await request(path + '/close', 'POST', body, token, { 'If-Match': old })).status).toBe(412);
  const headers = { 'If-Match': (await request(path)).headers.get('etag')!, 'Idempotency-Key': 'close-delivery' };
  expect((await request(path + '/close', 'POST', body, otherToken, headers)).status).toBe(404);
  expect((await request(path + '/close', 'POST', body, readToken, headers)).status).toBe(403);
  expect((await request(path + '/close', 'POST', { ...body, document: { title: 'empty', notes: '' } }, token, headers)).status).toBe(400);
  expect(await value(`/api/v1/tasks?parentId=${task.id}`)).toHaveLength(0);
  expect((await value(path)).status).not.toBe('done');
  const response = await request(path + '/close', 'POST', body, token, headers), result = await response.json() as any;
  expect(response.status).toBe(200);
  expect(result.data.task).toMatchObject({ status: 'done', completedAt: expect.any(Number) });
  expect(result.data.document).toMatchObject({ kind: 'node', parentId: task.id });
  expect(result.data.task.notes).toContain('用户最新说明');
  expect(result.data.task.notes).toContain(result.data.document.id);
  expect(result.data.document.notes).toContain(task.id);
  expect(result.change.changedCount).toBe(2);
  const replay = await request(path + '/close', 'POST', body, token, headers);
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true'); expect(await replay.json()).toEqual(result);
  expect(await value(`/api/v1/tasks?parentId=${task.id}`)).toHaveLength(1);
});
it('rolls back the staged delivery document when the TODO backlink cannot fit', async () => {
  const task = await value('/api/v1/tasks', 'POST', { ...todo, title: 'overflow-delivery' });
  const path = `/api/v1/tasks/${task.id}`, revision = await value(path + '/description');
  await value(path + '/description', 'PATCH', { expectedRevisionId: revision.id, notes: 'x'.repeat(99990) });
  const headers = { 'If-Match': (await request(path)).headers.get('etag')! };
  const response = await request(path + '/close', 'POST', { status: 'done', summary: 'summary', document: { title: 'document', notes: 'verified result' } }, token, headers);
  expect(response.status).toBe(400);
  expect(await value(`/api/v1/tasks?parentId=${task.id}`)).toHaveLength(0);
  const unchanged = await value(path);
  expect(unchanged.status).not.toBe('done'); expect(unchanged.notes).toHaveLength(99990);
});
it('isolates execute tokens from ordinary tokens, browser controls and other accounts', async () => {
  const execution = await createToken(cookie, 'execute');
  const task = await value('/api/v1/tasks', 'POST', { ...todo, title: 'execution-policy' }, execution.token);
  const path = `/api/v1/workspaces/${task.id}`;
  expect((await request(path)).status).toBe(403);
  expect((await request(path, 'GET', undefined, readToken)).status).toBe(403);
  expect((await request(path, 'GET', undefined, '', { Cookie: cookie })).status).toBe(401);
  expect((await request(path, 'GET', undefined, execution.token)).status).toBe(200);
  expect((await request(path, 'GET', undefined, execution.token, { 'X-Cortex-User': 'other' })).status).toBe(409);
  const otherExecution = await createToken(otherCookie, 'execute');
  expect((await request(path, 'GET', undefined, otherExecution.token)).status).toBe(404);
  expect((await request('/api/v1/agent-products', 'GET', undefined, execution.token)).status).toBe(200);
  expect((await request(`/api/v1/tasks/${task.id}/workspace-launch`, 'POST', {}, token)).status).toBe(403);
  expect((await request(`/api/v1/tasks/${task.id}/agents`, 'POST', {}, token)).status).toBe(403);
  expect((await request('/api/v1/agents/unknown/permissions', 'POST', {}, execution.token)).status).toBe(404);
  expect((await request('/api/agents/unknown/permissions', 'POST', {}, execution.token)).status).toBe(401);
  expect((await request('/api/servers', 'GET', undefined, execution.token)).status).toBe(401);
  await request(`/api/tokens/${execution.data.id}`, 'DELETE', undefined, '', { Cookie: cookie });
  expect((await request(path, 'GET', undefined, execution.token)).status).toBe(401);
});
it('persists API writes and idempotency before responding, across immediate server restart', async () => {
  const key = { 'Idempotency-Key': 'survive-restart' };
  const response = await request('/api/v1/tasks', 'POST', { ...todo, title: 'durable before reply' }, token, key);
  expect(response.status, await response.clone().text()).toBe(201);
  const task = (await response.json() as any).data;
  for (const ws of sockets) ws.terminate();
  // Abrupt exit: bypass the normal five-second sync flush and shutdown handler.
  child.kill('SIGKILL'); await new Promise(resolve => child.once('exit', resolve)); await start();
  expect(await value(`/api/v1/tasks/${task.id}`)).toMatchObject({ ...todo, title: 'durable before reply' });
  const retry = await request('/api/v1/tasks', 'POST', { ...todo, title: 'durable before reply' }, token, key);
  expect(retry.headers.get('Idempotency-Replayed')).toBe('true'); expect((await retry.json() as any).data.id).toBe(task.id);
});

it('accepts numeric priorities end to end and preserves independent quadrant flags', async () => {
  const created = await request('/api/v1/tasks', 'POST', { ...todo, title: 'Ten levels', priority: 10, important: false, urgent: true }).then(r => r.json()) as any;
  expect(created.data).toMatchObject({ priority: 10, important: false, urgent: true });
  for (let priority = 1; priority <= 10; priority++) {
    const response = await request(`/api/v1/tasks/${created.data.id}`, 'PATCH', { priority });
    expect(response.status).toBe(200);
    expect((await response.json() as any).data).toMatchObject({ priority, important: false, urgent: true });
  }
  for (const priority of [0, 11, 1.5, '10']) expect((await request(`/api/v1/tasks/${created.data.id}`, 'PATCH', { priority })).status).toBe(400);
});
