import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostPathsScript, hostRepositoryScript, parseHostPaths, parseHostRepository, validateHostPath } from '../src/workspaces/hostPaths';
import { terminalScript, endTerminalScript } from '../src/agents/terminal';
import { parsePanes, bootstrapScript, initializeWorkspaceLayout, stopRuntimeCommand } from '../src/workspaces/runtime';
import { deleteWorkspaceDataScript, gitStatusScript, parseGitState } from '../src/workspaces/git';
import { EMPTY_WORKSPACE, type WorkspaceEnvironment } from '../../../packages/core/src/index';
import { DB } from '../src/db';
import { AgentService } from '../src/agents/service';
import { WorkspaceService } from '../src/workspaces/service';

const clean: (() => void)[] = [];
afterEach(() => { clean.splice(0).reverse().forEach(fn => fn()); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nexus-reliability-'));
  mkdirSync(join(root, 'sockets'), { mode: 0o700 });
  const env = { ...process.env, HOME: root, TMUX_TMPDIR: join(root, 'sockets'), TMUX: undefined };
  const run = (script: string) => spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env, timeout: 10000 });
  const tmux = (...args: string[]) => spawnSync('tmux', args, { encoding: 'utf8', env, timeout: 5000 });
  clean.push(() => { tmux('kill-server'); rmSync(root, { recursive: true, force: true }); });
  return { root, run, tmux, env };
}

it('shares simultaneous host identity checks while retaining account isolation', async () => {
  const { root } = fixture(), db = new DB(join(root, 'identity-db'));
  let calls = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const config = { ...EMPTY_WORKSPACE, serverId: 'host' };
  const service = new WorkspaceService(db, { resolve: userId => ({ userId, host: 'fixture', password: '', sshDir: root }) }, () => ({ config, title: 'Task' }), async () => {
    calls++; await gate; return { code: 0, stdout: 'NEXUS_UID=1000\nNEXUS_MACHINE=fixture-machine\n', stderr: '' };
  });
  service.close(); clean.push(() => db.close());
  const env = { config, connectionHost: 'fixture' } as WorkspaceEnvironment;
  const burst = Array.from({ length: 8 }, () => service.ensureExecutionIdentity('alice', env));
  expect(calls).toBe(1); release(); await Promise.all(burst);
  await service.ensureExecutionIdentity('alice', env); expect(calls).toBe(1);
  await expect(service.ensureExecutionIdentity('bob', env)).rejects.toThrow('另一个 Nexus 账号');
  expect(calls).toBe(2);
});

describe('read-only remote path suggestions', () => {
  it('expands the remote HOME, distinguishes repos/worktrees/bare repos and handles literal shell syntax', () => {
    const { root, run } = fixture();
    for (const name of ['普通 目录', '.hidden', 'repo', 'bare', 'tree', '$(touch injected)']) mkdirSync(join(root, name));
    writeFileSync(join(root, 'tree/.git'), 'gitdir: /not-read');
    for (const [dir, args] of [['repo', []], ['bare', ['--bare']]] as const)
      expect(spawnSync('git', ['init', ...args, '-b', 'develop', join(root, dir)]).status).toBe(0);
    symlinkSync(join(root, 'repo'), join(root, 'repo-link'));
    const list = parseHostPaths(run(hostPathsScript('~')).stdout);
    expect(list.directory).toBe(root);
    expect(list.entries.filter(e => e.repository).map(e => e.name).sort()).toEqual(['bare', 'repo', 'repo-link', 'tree']);
    expect(list.entries.some(e => e.name === '.hidden')).toBe(true);
    expect(parseHostPaths(run(hostPathsScript('~/普通')).stdout).entries.map(e => e.name)).toEqual(['普通 目录']);
    expect(parseHostPaths(run(hostPathsScript('~/$(touch')).stdout).entries[0]?.name).toBe('$(touch injected)');
    expect(existsSync(join(root, 'injected'))).toBe(false);
    expect(parseHostRepository(run(hostRepositoryScript('~/repo')).stdout)).toMatchObject({ valid: true, branch: 'develop' });
    expect(parseHostRepository(run(hostRepositoryScript('~/普通 目录')).stdout).valid).toBe(false);
    expect(run(hostPathsScript(root + '/missing/')).status).not.toBe(0);
    for (const value of ['relative', '/bad\npath', '/bad\0path', 1]) expect(() => validateHostPath(value)).toThrow();
  });
  it('bounds directory output and filters before applying the limit', () => {
    const { root, run } = fixture();
    for (let i = 0; i < 105; i++) mkdirSync(join(root, `dir-${i}`));
    const result = parseHostPaths(run(hostPathsScript(root + '/dir-')).stdout);
    expect(result.entries).toHaveLength(100); expect(result.truncated).toBe(true);
    expect(parseHostPaths(run(hostPathsScript(root + '/dir-104')).stdout).entries).toHaveLength(1);
  });
});

describe('real tmux session targets', () => {
  it('creates, registers, reuses and ends an owned shell using real tmux option targets', async () => {
    const { root, run, tmux } = fixture();
    const first = run(terminalScript('agent-1', 'nxt-agent-1', root));
    expect(first.status, first.stderr).toBe(0);
    const pane = parsePanes(first.stdout)[0]!;
    // new-session returns before the forked shell necessarily completes chdir.
    // Poll the real process metadata; an incorrect -c still fails this check.
    await expect.poll(() => tmux('display-message', '-p', '-t', pane.id, '#{pane_current_path}').stdout.trim()).toBe(root);
    expect(tmux('show-options', '-v', '-t', pane.sessionId + ':', '@nexus_agent').stdout.trim()).toBe('agent-1');
    expect(parsePanes(run(terminalScript('agent-1', 'nxt-agent-1', root)).stdout)[0]?.id).toBe(pane.id);
    const mismatched = run(endTerminalScript('agent-1', { ...pane, pid: pane.pid + 1 }));
    expect(mismatched.status).not.toBe(0);
    expect(tmux('has-session', '-t', pane.sessionId + ':').status).toBe(0);
    expect(run(endTerminalScript('agent-1', pane)).status).toBe(0);
    expect(run(endTerminalScript('agent-1', pane)).status).toBe(0);
  });
  it('destroys only the exact Workspace tmux session and handles an absent on-demand session', () => {
    const { run, tmux } = fixture();
    expect(tmux('new-session', '-d', '-s', 'workspace-session').status).toBe(0);
    expect(tmux('new-session', '-d', '-s', 'workspace-session-extra').status).toBe(0);
    const environment = { config: { ...EMPTY_WORKSPACE, terminalPolicy: 'on-demand' }, managed: true, session: 'workspace-session' } as WorkspaceEnvironment;
    const result = run(stopRuntimeCommand(environment));
    expect(result.status, result.stderr).toBe(0);
    expect(tmux('has-session', '-t', '=workspace-session:').status).not.toBe(0);
    expect(tmux('has-session', '-t', '=workspace-session-extra:').status).toBe(0);
    expect(run(stopRuntimeCommand(environment)).status).toBe(0);
  });
  it('never adopts or ends another session just because its name matches', () => {
    const { root, run, tmux } = fixture();
    expect(tmux('new-session', '-d', '-s', 'nxt-agent-1').status).toBe(0);
    const result = run(terminalScript('agent-1', 'nxt-agent-1', root));
    expect(result.status).not.toBe(0); expect(result.stderr).toContain('不属于');
    expect(tmux('has-session', '-t', '=nxt-agent-1:').status).toBe(0);
  });
});

describe('partially provisioned SSH Workspace cleanup', () => {
  it('recovers the owned failed root, removes it and permits idempotent deletion without touching its source', async () => {
    const { root, run } = fixture(), db = new DB(join(root, 'data'));
    const e: WorkspaceEnvironment = { id: 'failed-env', taskId: 'task', config: { ...EMPTY_WORKSPACE, serverId: 'host', localRepository: root + '/missing-source', source: 'local', terminalPolicy: 'on-demand' }, connectionHost: 'fixture', state: 'failed', managed: true, session: 'unused', resourceId: '', directory: '', createdAt: 1, updatedAt: 1 };
    initializeWorkspaceLayout(e);
    const prepared = run(bootstrapScript(e)); expect(prepared.status).not.toBe(0);
    const owned = join(root, '.local/share/nexus/workspaces/failed-env');
    expect(existsSync(join(owned, '.nexus-workspace'))).toBe(true);
    db.saveWorkspaceRecord('alice', 'environment', e, 'request', 'fingerprint');
    const service = new WorkspaceService(db, { resolve: user => user === 'alice' ? { userId: user, host: 'fixture', password: '', sshDir: root } : null }, () => ({ config: e.config, title: 'task' }), async (_connection, command, options) => {
      const result = run(command === 'sh -s' ? options?.input ?? '' : command);
      return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
    });
    service.close(); clean.push(() => db.close());
    const plan = await service.cleanupPlan('alice', e.id);
    expect(plan.inspectionError).toBeUndefined(); expect(plan.git?.dirty).toBe(false);
    expect(service.environment('alice', e.id).workRoot).toBe(owned);
    // A never-started durable Agent must be stoppable even though the environment is failed.
    const failedAgent = { id: 'failed-agent', environmentId: e.id, taskId: 'task', name: 'Failed Agent', mode: 'codex', state: 'failed', stage: 'environment', persistentHost: true, directory: '', createdAt: 1, updatedAt: 1 };
    db.saveAgentRecord('alice', failedAgent);
    const agents = new AgentService(db, service, () => ({ withStore: () => { throw new Error('No task writes during cleanup'); } }));
    agents.close();
    expect((await agents.destroyEnvironment('alice', e.id, { confirm: true, stopAgents: true, deleteData: true })).dataDeletedAt).toBeGreaterThan(0);
    expect(agents.get('alice', 'failed-agent').state).toBe('stopped');
    expect(existsSync(owned)).toBe(false);
    expect((await service.deleteData('alice', e.id, true)).state).toBe('stopped');
    expect(() => service.environment('bob', e.id)).toThrow();
  });
  it('does not erase dirty partial clones or an unmarked/replaced root', () => {
    const { root, run } = fixture();
    const path = join(root, 'owned'); mkdirSync(join(path, 'repo'), { recursive: true });
    writeFileSync(join(path, 'repo/important.txt'), 'uncommitted');
    const e = { id: 'environment', layoutVersion: 2, workRoot: path, directory: '', config: EMPTY_WORKSPACE } as WorkspaceEnvironment;
    expect(parseGitState(run(gitStatusScript(e)).stdout).dirty).toBe(true);
    expect(run(deleteWorkspaceDataScript(e, false)).status).not.toBe(0);
    expect(existsSync(join(path, 'repo/important.txt'))).toBe(true);
  });
});
