import React from 'react';
import { Link, useLocation } from 'react-router';
import { ArrowUpRight, Bot, ClipboardCheck, MessageCircle, TriangleAlert } from 'lucide-react';
import { cn, Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownTrigger } from '@nexus/ui';
import { useTaskAgentActivities } from './TaskAgentActivityProvider';
import { agentActivityLabels } from './taskAgentActivity';

const icons = { running: Bot, review: ClipboardCheck, waiting: MessageCircle, error: TriangleAlert };

export function TaskAgentBadge({ taskId, compact = false, passive = false }: { taskId: string; compact?: boolean | 'mobile'; passive?: boolean }) {
  const activity = useTaskAgentActivities().get(taskId);
  const location = useLocation();
  if (!activity) return null;
  const { kind, agents } = activity;
  const Icon = icons[kind];
  const label = `Agent ${agentActivityLabels[kind]}${agents.length > 1 ? ` · ${agents.length} 个 Agent` : ''}`;
  const description = agents.map(agent => `${agent.name}：${agent.detail}`).join('\n');
  const content = <><Icon size={14} aria-hidden="true" /><span className="task-agent-label">{agentActivityLabels[kind]}</span>{agents.length > 1 && <span className="task-agent-count tabular-nums">{agents.length > 99 ? '99+' : agents.length}</span>}</>;
  const className = cn('task-agent-badge nodrag nopan nowheel', compact === true && 'task-agent-compact', compact === 'mobile' && 'task-agent-mobile');
  if (passive) return <span className={className} data-agent-activity={kind} data-agent-task={taskId} aria-label={label} title={`${label}\n${description}`}>{content}</span>;
  return <Dropdown>
    <DropdownTrigger asChild>
      <button type="button" className={className} data-agent-activity={kind} data-agent-task={taskId} aria-label={label} title={`${label}\n${description}`}
        onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        {content}
      </button>
    </DropdownTrigger>
    <DropdownContent aria-label="任务的 Agent" aria-labelledby={undefined} align="start" collisionPadding={12} className="max-h-80 w-64 max-w-[calc(100vw-24px)] overflow-y-auto"
      onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <DropdownLabel>当前 Agent · {agents.length}</DropdownLabel>
      {agents.map(agent => {
        const AgentIcon = icons[agent.kind];
        return <DropdownItem key={agent.id} asChild>
          <Link to={`/work/agents/${encodeURIComponent(agent.id)}`} state={{ returnTo: `${location.pathname}${location.search}` }}>
            <AgentIcon size={14} aria-hidden="true" className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1"><span className="block truncate text-control">{agent.name}</span><span className="block text-micro text-muted">{agent.detail}</span></span>
            <ArrowUpRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
          </Link>
        </DropdownItem>;
      })}
    </DropdownContent>
  </Dropdown>;
}
