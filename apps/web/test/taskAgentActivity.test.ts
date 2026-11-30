import { describe, expect, it } from 'vitest';
import type { WorkspaceAgent, AgentRoundState } from '@nexus/core';
import { agentActivityKind, taskAgentActivity } from '../src/shared/taskAgentActivity';

const agent = (id: string, state: WorkspaceAgent['state'], round?: AgentRoundState): WorkspaceAgent => ({
  id, name: id, taskId: 'task', state, mode: 'codex', workspaceId: null, environmentId: 'env',
  command: '', prompt: '', directory: '', worktree: false, stage: 'ready', canResume: false, createdAt: 1, updatedAt: 1,
  currentRound: round ? { id: `round-${id}`, agentId: id, taskId: 'task', sequence: 1, kind: 'auto', objective: '', expectedOutcome: '', acceptanceCriteria: [], state: round, createdAt: 1, updatedAt: 1 } : undefined,
});

describe('task Agent signals', () => {
  it('keeps an unreviewed result after its process stops, then removes it after acceptance', () => {
    expect(agentActivityKind(agent('a', 'stopped', 'awaiting_review'))).toBe('review');
    expect(agentActivityKind(agent('a', 'stopped', 'accepted'))).toBeNull();
    expect(agentActivityKind(agent('a', 'idle', 'accepted'))).toBeNull();
  });
  it('never infers execution from a stale running round on an idle or failed session', () => {
    expect(agentActivityKind(agent('a', 'idle', 'running'))).toBeNull();
    expect(agentActivityKind(agent('a', 'disconnected', 'running'))).toBe('error');
    expect(agentActivityKind(agent('a', 'failed', 'running'))).toBe('error');
    expect(agentActivityKind(agent('a', 'stopped', 'waiting_user'))).toBeNull();
    for (const state of ['queued', 'preparing', 'starting', 'running'] as const)
      expect(agentActivityKind(agent('a', state))).toBe('running');
  });
  it('groups only directly bound Agents and prioritizes human attention without losing concurrent work', () => {
    const activities = taskAgentActivity([
      agent('run', 'running'), agent('review', 'idle', 'awaiting_review'),
      { ...agent('wait', 'waiting'), waitReason: 'permission' }, agent('old', 'stopped'),
      { ...agent('other', 'running'), taskId: 'other-task' },
    ]);
    expect(activities.get('task')?.kind).toBe('waiting');
    expect(activities.get('task')?.agents.map(a => a.id)).toEqual(['wait', 'review', 'run']);
    expect(activities.get('task')?.agents[0]?.detail).toBe('等待工具授权');
    expect(activities.get('other-task')?.agents).toHaveLength(1);
    expect(activities.has('parent-task')).toBe(false);
  });
});
