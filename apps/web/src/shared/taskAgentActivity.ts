import type { WorkspaceAgent } from '@nexus/core';

export const agentActivityLabels = {
  waiting: '等回复', review: '待验收', error: '需处理', running: '执行中',
} as const;
export type AgentActivityKind = keyof typeof agentActivityLabels;
export interface TaskAgentActivity {
  kind: AgentActivityKind;
  agents: { id: string; name: string; kind: AgentActivityKind; detail: string }[];
}
const priority: AgentActivityKind[] = ['waiting', 'review', 'error', 'running'];

/** Only current work counts. A stopped session can still have an unreviewed deliverable. */
export function agentActivityKind(agent: WorkspaceAgent): AgentActivityKind | null {
  if (agent.currentRound?.state === 'awaiting_review') return 'review';
  if (agent.state === 'stopped') return null;
  if (['failed', 'disconnected', 'interrupted'].includes(agent.state)) return 'error';
  if (agent.state === 'waiting' || agent.currentRound?.state === 'waiting_user') return 'waiting';
  if (['queued', 'preparing', 'starting', 'running'].includes(agent.state)) return 'running';
  return null;
}

export function taskAgentActivity(agents: WorkspaceAgent[]): Map<string, TaskAgentActivity> {
  const result = new Map<string, TaskAgentActivity>();
  for (const agent of agents) {
    const kind = agentActivityKind(agent);
    if (!kind) continue;
    let activity = result.get(agent.taskId);
    if (!activity) { activity = { kind, agents: [] }; result.set(agent.taskId, activity); }
    activity.agents.push({
      id: agent.id, name: agent.name, kind,
      detail: kind === 'waiting' && agent.waitReason === 'permission' ? '等待工具授权'
        : kind === 'running' && ['queued', 'preparing', 'starting'].includes(agent.state) ? '正在准备执行'
        : kind === 'error' ? '检查连接或执行状态' : agentActivityLabels[kind],
    });
  }
  for (const activity of result.values()) {
    activity.agents.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind) || a.id.localeCompare(b.id));
    activity.kind = activity.agents[0]!.kind;
  }
  return result;
}
