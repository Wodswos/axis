import { createHash } from 'node:crypto';
import { isProject, priorityOf, resolveWorkspace, type NexusData, type Task } from '../../../packages/core/src/index';
import type { NexusStore } from '../../../packages/crdt/src/store';

export const taskUrl = (id: string) => `/tasks?focusTask=${encodeURIComponent(id)}`;
export const taskSummary = (task: Task) => ({ id: task.id, title: task.title, kind: task.kind ?? 'todo', project: isProject(task), parentId: task.parentId, status: task.status, priority: priorityOf(task), startAt: task.startAt ?? null, dueAt: task.dueAt ?? null, url: taskUrl(task.id) });

export function taskPath(tasks: Task[] | Map<string, Task>, task: Task) {
  const byId = Array.isArray(tasks) ? new Map(tasks.map(value => [value.id, value])) : tasks, seen = new Set<string>(), path: Task[] = [];
  let current: Task | undefined = task;
  while (current && !seen.has(current.id)) { path.unshift(current); seen.add(current.id); current = current.parentId ? byId.get(current.parentId) : undefined; }
  return path.map(taskSummary);
}

export function taskContext(data: NexusData, task: Task, offset: number, limit: number) {
  const children = data.tasks.filter(value => !value.deletedAt && value.parentId === task.id).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const workspace = resolveWorkspace(data, task.id);
  return { task, path: taskPath(data.tasks, task), children: { data: children.slice(offset, offset + limit).map(taskSummary), total: children.length, offset, limit },
    resources: data.links.filter(link => !link.deletedAt && link.taskId === task.id),
    workspace: { disabled: workspace.disabled, workspaceSource: workspace.workspaceSource, environmentSource: workspace.environmentSource, workspaceId: workspace.workspaceId, environmentId: workspace.environmentId },
    url: taskUrl(task.id) };
}

/** Called inside withStore's staged transaction: document, backlink and status commit together. */
export function deliverTask(store: NexusStore, task: Task, title: string, notes: string, summary: string, status?: 'done' | 'archived') {
  const document = store.createTask({ title, kind: 'node', project: false, parentId: task.id, status: 'todo', notes: `${notes}\n\n来源工单：[打开 TODO](${taskUrl(task.id)})` });
  const block = `交付记录：${summary}\n\n[交付文档](${taskUrl(document.id)})`;
  const updatedNotes = `${task.notes ?? ''}${task.notes ? '\n\n' : ''}${block}`;
  if (updatedNotes.length > 100000 || (document.notes?.length ?? 0) > 100000) throw new Error('交付文档或工单正文超过 100000 字符');
  store.updateTask(task.id, { notes: updatedNotes });
  if (status) store.setTaskStatus(task.id, status);
  return document;
}

function compact(value: unknown) {
  if (typeof value === 'string' && value.length > 240) return { characters: value.length, sha256: createHash('sha256').update(value).digest('hex') };
  return value ?? null;
}

/** Include cascades and no-ops, but never repeat large descriptions in a receipt. */
export function changeReceipt(operation: string, before: NexusData, after: NexusData) {
  const changes: object[] = [];
  const tasks = new Map(after.tasks.map(task => [task.id, task]));
  for (const resource of ['tasks', 'habits', 'habitLogs', 'reviews'] as const) {
    const old = new Map(before[resource].map(value => [value.id, value]));
    const next = new Map(after[resource].map(value => [value.id, value]));
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      const a = old.get(id) as unknown as Record<string, unknown> | undefined, b = next.get(id) as unknown as Record<string, unknown> | undefined;
      const fields: Record<string, unknown> = {};
      for (const field of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
        if (['updatedAt', 'createdAt', 'ownerId', 'id'].includes(field)) continue;
        if (JSON.stringify(a?.[field]) !== JSON.stringify(b?.[field])) fields[field] = { before: compact(a?.[field]), after: compact(b?.[field]) };
      }
      if (!Object.keys(fields).length) continue;
      changes.push({ resource, id, action: !a ? 'created' : !b ? 'deleted' : 'updated', ...(resource === 'tasks' ? { url: taskUrl(id), path: taskPath(tasks, (b ?? a) as unknown as Task) } : {}), fields });
    }
  }
  return { operation, outcome: 'applied', changedCount: changes.length, changes };
}
