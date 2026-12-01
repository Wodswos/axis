import { Task, Priority, LegacyPriority } from './types';
import { activeTasks, buildChildrenMap, isStructural, sortSiblings } from './tree';

export type QuadrantKey = 'do' | 'plan' | 'delegate' | 'eliminate';

export const PRIORITY_ORDER: Priority[] = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
export const LEGACY_PRIORITY: Record<LegacyPriority, Priority> = { P0: 10, P1: 7, P2: 4, P3: 1 };
export function isPriority(value: unknown): value is Priority {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10;
}
export function isLegacyPriority(value: unknown): value is LegacyPriority {
  return typeof value === 'string' && Object.hasOwn(LEGACY_PRIORITY, value);
}
export function normalizePriority(value: unknown): Priority | undefined {
  return isPriority(value) ? value : isLegacyPriority(value) ? LEGACY_PRIORITY[value] : undefined;
}
export const PRIORITY_META = Object.fromEntries(PRIORITY_ORDER.map(value => [value, {
  label: `${value} 级${value === 10 ? ' · 最高' : value === 1 ? ' · 最低' : ''}`,
}])) as Record<Priority, { label: string }>;

/** 任务的显式优先级;缺省时回退到 important/urgent 推导,保证新老数据一致 */
export function priorityOf(task: Task): Priority {
  const explicit = normalizePriority(task.priority);
  if (explicit !== undefined) return explicit;
  if (task.important && task.urgent) return 10;
  if (task.important) return 7;
  if (task.urgent) return 4;
  return 1;
}

/** An implicit priority still needs a deliberate choice, including level 1. */
export function needsPriorityReview(task: Task): boolean {
  return !isStructural(task) && task.priority == null && !task.important && !task.urgent;
}

/** Unfinished tasks come first, then 10–1, deadline and manual order. */
export function compareTaskPriority(a: Task, b: Task): number {
  return Number(a.status === 'done') - Number(b.status === 'done')
    || PRIORITY_ORDER.indexOf(priorityOf(a)) - PRIORITY_ORDER.indexOf(priorityOf(b))
    || (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)
    || sortSiblings(a, b);
}

/** Promote branches containing high-priority work while keeping every parent above its children. */
export function prioritySortedChildren(tasks: Task[]): Map<string | null, Task[]> {
  const children = buildChildrenMap(tasks);
  const ranks = new Map<string, number>();
  const traversal = [...(children.get(null) ?? [])];
  for (let index = 0; index < traversal.length; index++) {
    for (const child of children.get(traversal[index]!.id) ?? []) traversal.push(child);
  }
  for (const task of traversal.reverse()) {
    let value = isStructural(task) || task.status === 'done' ? PRIORITY_ORDER.length : PRIORITY_ORDER.indexOf(priorityOf(task));
    for (const child of children.get(task.id) ?? []) value = Math.min(value, ranks.get(child.id)!);
    ranks.set(task.id, value);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)! || compareTaskPriority(a, b));
  return children;
}

/** Only legacy writes encode a quadrant. Numeric priority is independent. */
export function quadrantFields(p: Priority | LegacyPriority): Partial<Pick<Task, 'important' | 'urgent'>> {
  return isLegacyPriority(p) ? { important: p === 'P0' || p === 'P1', urgent: p === 'P0' || p === 'P2' } : {};
}

/** 四象限 → 优先级(矩阵拖拽等按象限改任务时使用) */
export function quadrantToPriority(q: QuadrantKey): Priority {
  if (q === 'do') return 10;
  if (q === 'plan') return 7;
  if (q === 'delegate') return 4;
  return 1;
}

export const QUADRANTS: {
  key: QuadrantKey;
  title: string;
  sub: string;
  important: boolean;
  urgent: boolean;
}[] = [
  { key: 'plan', title: '计划', sub: '重要 · 不紧急', important: true, urgent: false },
  { key: 'do', title: '立即做', sub: '重要 · 紧急', important: true, urgent: true },
  { key: 'eliminate', title: '淘汰', sub: '不重要 · 不紧急', important: false, urgent: false },
  { key: 'delegate', title: '委托 / 快速处理', sub: '不重要 · 紧急', important: false, urgent: true },
];

export function quadrantOf(task: Task): QuadrantKey {
  if (task.important && task.urgent) return 'do';
  if (task.important && !task.urgent) return 'plan';
  if (!task.important && task.urgent) return 'delegate';
  return 'eliminate';
}

/** 四象限任务:默认未完成,由视图设置决定是否一并显示已完成项。 */
export function matrixTasks(tasks: Task[], now: Date, showDone = false): Task[] {
  // 不再按 7 天窗口过滤:远期有日期的任务也会在矩阵里消失,违背"设了时间就该看见"。
  // 由视图按到期先后排序、限量展示;结构性节点(非 TODO)不进矩阵。
  void now;
  return activeTasks(tasks).filter(
    (t) => !t.deletedAt && !isStructural(t) && (t.status === 'todo' || t.status === 'doing' || showDone && t.status === 'done'),
  );
}
