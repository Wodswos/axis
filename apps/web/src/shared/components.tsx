import React from 'react';
import { Check, FileText, X } from 'lucide-react';
import { cn, Badge } from '@axis/ui';
import {
  EventKind,
  Task,
  Tag,
  dayKeyOf,
  addDays,
  fmtDuration,
  Priority,
  PRIORITY_META,
  PRIORITY_ORDER,
  priorityOf,
  needsPriorityReview,
  taskViewStatus,
} from '@axis/core';

/** A quiet visual mark with a larger independent pointer target. */
export function TaskCheckbox({
  done,
  onChange,
  className,
}: {
  done: boolean;
  onChange: () => void;
  className?: string;
}) {
  return (
    <button
      role="checkbox"
      aria-checked={done}
      aria-label={done ? '标记未完成' : '完成'}
      onClick={(event) => {
        event.stopPropagation();
        onChange();
      }}
      className={cn('task-check', className)}
    >
      <span className="task-check-mark">{done && <Check size={11} strokeWidth={1.8} />}</span>
    </button>
  );
}

export function DueBadge({ task, now = new Date() }: { task: Task; now?: Date }) {
  if (task.dueAt == null) return null;
  const d = new Date(task.dueAt);
  const todayKey = dayKeyOf(now);
  const key = dayKeyOf(d);
  const overdue = task.status !== 'done' && task.dueAt < new Date(now).setHours(0, 0, 0, 0);
  const label =
    key === todayKey
      ? '今天'
      : key === dayKeyOf(addDays(now, 1))
        ? '明天'
        : `${d.getMonth() + 1}/${d.getDate()}`;
  const time =
    d.getHours() !== 0 || d.getMinutes() !== 0
      ? ` ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      : '';
  return (
    <span
      className={cn(
        'shrink-0 text-micro',
        task.status === 'done' ? 'text-[var(--task-completed-text)]' : overdue ? 'text-[var(--danger)]' : key === todayKey ? 'text-[var(--accent-solid)]' : 'text-muted',
      )}
    >
      {label}
      {time}
      {overdue && ' · 逾期'}
    </span>
  );
}

export function TagChip({ tag, onClick }: { tag: Tag; onClick?: () => void }) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-micro text-muted transition-colors hover:border-[var(--border-strong)]"
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: tag.color ?? 'var(--accent-from)' }} />
      <span className="ml-1">{tag.name}</span>
    </button>
  );
}

export function EstimateBadge({ min }: { min: number }) {
  return <Badge>⏱ {fmtDuration(min)}</Badge>;
}

export function SubtreeProgress({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 text-micro text-muted">
      <span className="relative h-1 w-8 overflow-hidden rounded-full bg-[var(--border)]">
        <span
          className="absolute inset-y-0 left-0 gradient-bg"
          style={{ width: `${(done / total) * 100}%` }}
        />
      </span>
      {done}/{total}
    </span>
  );
}

export const EVENT_KIND_STYLE: Record<EventKind, { label: string; color: string; dim: string }> = {
  focus: { label: '专注', color: 'var(--accent-primary)', dim: 'var(--accent-surface)' },
  meeting: { label: '会议', color: 'var(--accent-primary)', dim: 'var(--accent-surface)' },
  personal: { label: '个人', color: 'var(--accent-primary)', dim: 'var(--accent-surface)' },
  routine: { label: '例行', color: 'var(--accent-primary)', dim: 'var(--accent-surface)' },
};

/** Shared semantic colors for every task view. */
export const PRIORITY_VAR = Object.fromEntries(PRIORITY_ORDER.map(p => [p, `var(--priority-${p})`])) as Record<Priority, string>;
export function taskPriorityColor(task: Task): string {
  return task.status === 'done' ? 'var(--task-completed-marker)' : PRIORITY_VAR[priorityOf(task)];
}
export function taskPrioritySurface(task: Task): string {
  return task.status === 'done' ? 'var(--task-completed-surface)' : `var(--priority-${priorityOf(task)}-surface)`;
}
export function priorityText(priority: Priority): string { return `var(--priority-${priority}-text)`; }

export function PriorityDot({ task, className }: { task: Task; className?: string }) {
  const p = priorityOf(task);
  const unreviewed = needsPriorityReview(task);
  const done = task.status === 'done';
  const label = `${done ? '已完成 · ' : ''}${unreviewed ? '待分级 · 默认 1 级' : `优先级 ${PRIORITY_META[p].label}`}`;
  return <span
    data-priority={p}
    data-priority-review={unreviewed ? 'pending' : 'confirmed'}
    className={cn('inline-flex h-5 min-w-6 shrink-0 items-center justify-center rounded-[var(--radius-xs)] px-1 text-micro font-medium tabular-nums', className)}
    style={{ background: done || unreviewed ? 'var(--task-completed-surface)' : PRIORITY_VAR[p], color: done || unreviewed ? 'var(--task-completed-text)' : priorityText(p) }}
    title={label} aria-label={label}
  >{unreviewed ? '·' : p}</span>;
}

/** Explicit numbers accompany color; a two-row grid stays usable on phones. */
export function PriorityPicker({ value, onChange, disabled = false }: {
  value?: Priority;
  onChange: (priority: Priority) => void;
  disabled?: boolean;
}) {
  return <div className="space-y-2">
    <p className="text-xs text-muted">1 最低 · 10 最高</p>
    <div className="grid grid-cols-5 gap-2" role="group" aria-label="选择优先级">
      {[...PRIORITY_ORDER].reverse().map(p => <button key={p} type="button" disabled={disabled}
        title={PRIORITY_META[p].label} aria-label={PRIORITY_META[p].label} aria-pressed={value === p}
        onClick={() => onChange(p)}
        className="priority-option flex min-h-11 items-center justify-center rounded-[var(--radius-sm)] border text-control tabular-nums"
        style={{ background: PRIORITY_VAR[p], color: priorityText(p) }}
      >{p}</button>)}
    </div>
  </div>;
}

/** Shared type picker for executable TODO tasks and text content nodes. */
export function KindToggle({
  value,
  onChange,
}: {
  value: 'todo' | 'node';
  onChange: (k: 'todo' | 'node') => void;
}) {
  const opts: { k: 'todo' | 'node'; label: string; icon: React.ReactNode; hint: string }[] = [
    {
      k: 'todo',
      label: 'TODO 任务',
      icon: <Check className="h-3.5 w-3.5" />,
      hint: '可勾选完成、有状态/优先级/时间',
    },
    {
      k: 'node',
      label: '文本节点',
      icon: <FileText className="h-3.5 w-3.5" />,
      hint: '记录说明、结论或数据，可作为叶子或包含子节点',
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {opts.map(({ k, label, icon, hint }) => {
        const active = value === k;
        return (
          <button
            key={k}
            type="button"
            title={hint}
            onClick={() => onChange(k)}
            className={cn(
              'flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] border py-1.5 text-micro transition-all',
              active
                ? 'gradient-bg border-transparent text-inverse shadow-sm'
                : 'text-muted hover:text-foreground',
            )}
            style={active ? undefined : { borderColor: 'var(--border)' }}
          >
            {icon}
            <span className="font-medium leading-none">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export { DateTimeField } from './TaskDateField';

/** 自动状态徽标:完成 + 开始/截止时间窗推导(taskViewStatus),零操作 */
export function StatusBadge({ task }: { task: Task }) {
  const s = taskViewStatus(task);
  const dot: Record<typeof s.tone, string> = {
    success: 'bg-[var(--success)]',
    danger: 'bg-[var(--danger)]',
    warning: 'bg-[var(--warning)]',
    accent: 'bg-[var(--accent-from)]',
    muted: 'bg-[var(--muted-foreground)]',
    default: 'bg-[var(--muted-foreground)]',
  };
  const text: Record<typeof s.tone, string> = {
    success: 'text-[var(--success)]',
    danger: 'text-[var(--danger)]',
    warning: 'text-[var(--warning)]',
    accent: 'text-[var(--accent-from)]',
    muted: 'text-muted',
    default: 'text-muted',
  };
  return (
    <span
      className={cn('inline-flex shrink-0 items-center gap-1 text-micro', task.status === 'done' ? 'text-[var(--task-completed-text)]' : text[s.tone])}
      title={`状态:${s.label}(按完成/开始/截止自动判断)`}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', dot[task.status === 'done' ? 'muted' : s.tone])} />
      {s.label}
    </span>
  );
}

/** 统计小方块 */
export function StatTile({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="glass rounded-[var(--radius-lg)] px-3.5 py-3">
      <div className="text-micro text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular">{value}</div>
      {sub && <div className="text-micro text-muted/70">{sub}</div>}
    </div>
  );
}
