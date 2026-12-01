import type { Task } from './types';

export type TaskReminder = { id: string; kind: 'start' | 'due'; offsetMinutes: number } | { id: string; kind: 'absolute'; at: number };
export type NotificationKind = 'task.reminder' | 'agent.completed' | 'agent.stage' | 'agent.input' | 'agent.failed';
export const NOTIFICATION_KINDS: NotificationKind[] = ['task.reminder', 'agent.completed', 'agent.stage', 'agent.input', 'agent.failed'];
export interface AppNotification {
  id: number; ownerId: string; key: string; kind: NotificationKind; title: string; body: string;
  taskId?: string; agentId?: string; createdAt: number; expiresAt: number; readAt?: number;
}
export interface NotificationPreferences {
  categories: Record<NotificationKind, boolean>;
  quietStart: string; quietEnd: string; timeZone: string; preview: boolean;
}
export const defaultNotificationPreferences = (): NotificationPreferences => ({
  categories: Object.fromEntries(NOTIFICATION_KINDS.map(kind => [kind, true])) as Record<NotificationKind, boolean>,
  quietStart: '', quietEnd: '', timeZone: 'Asia/Shanghai', preview: false,
});
export function validateTaskReminders(value: unknown): asserts value is TaskReminder[] {
  if (!Array.isArray(value) || value.length > 8) throw new Error('任务提醒最多 8 项');
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(item.id) || ids.has(item.id)) throw new Error('提醒 ID 无效或重复');
    ids.add(item.id);
    if (item.kind === 'absolute') {
      if (!Number.isSafeInteger(item.at) || item.at <= 0 || item.at > 8640000000000000) throw new Error('提醒时间无效');
    } else if (!['start', 'due'].includes(item.kind) || !Number.isInteger(item.offsetMinutes) || item.offsetMinutes < -525600 || item.offsetMinutes > 525600) throw new Error('提醒偏移无效');
  }
}
export function validateNotificationPreferences(value: unknown): NotificationPreferences {
  if (!value || typeof value !== 'object') throw new Error('通知设置无效');
  const v = value as NotificationPreferences;
  if (!v.categories || NOTIFICATION_KINDS.some(kind => typeof v.categories[kind] !== 'boolean') || typeof v.preview !== 'boolean') throw new Error('通知分类无效');
  if (![v.quietStart, v.quietEnd].every(time => typeof time === 'string' && (time === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(time))) || !!v.quietStart !== !!v.quietEnd) throw new Error('请填写完整的免打扰时段');
  if (typeof v.timeZone !== 'string' || v.timeZone.length > 100) throw new Error('时区无效');
  try { new Intl.DateTimeFormat('en', { timeZone: v.timeZone }); } catch { throw new Error('时区无效'); }
  return { categories: Object.fromEntries(NOTIFICATION_KINDS.map(kind => [kind, v.categories[kind]])) as NotificationPreferences['categories'], quietStart: v.quietStart, quietEnd: v.quietEnd, timeZone: v.timeZone, preview: v.preview };
}
export function notificationQuiet(preferences: NotificationPreferences, now: number): boolean {
  if (!preferences.quietStart || !preferences.quietEnd || preferences.quietStart === preferences.quietEnd) return false;
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: preferences.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  return preferences.quietStart < preferences.quietEnd ? time >= preferences.quietStart && time < preferences.quietEnd : time >= preferences.quietStart || time < preferences.quietEnd;
}
export interface TaskNotificationPlan { key: string; taskId: string; at: number; title: string; body: string }
export function planTaskNotifications(ownerId: string, tasks: Task[]): TaskNotificationPlan[] {
  return tasks.flatMap(task => {
    if (!task || typeof task.id !== 'string') return [];
    if (task.kind === 'node' || task.project || task.deletedAt || ['done', 'archived'].includes(task.status)) return [];
    try { validateTaskReminders(task.reminders ?? []); } catch { return []; }
    return (task.reminders ?? []).flatMap(reminder => {
      const base = reminder.kind === 'absolute' ? reminder.at : reminder.kind === 'start' ? task.startAt : task.dueAt;
      if (base == null || !Number.isFinite(base)) return [];
      const at = base + (reminder.kind === 'absolute' ? 0 : reminder.offsetMinutes * 60000);
      if (!Number.isSafeInteger(at) || at <= 0 || at > 8640000000000000) return [];
      return [{ key: `task:${ownerId}:${task.id}:${reminder.id}:${at}`, taskId: task.id, at, title: typeof task.title === 'string' && task.title ? task.title : '任务提醒', body: reminder.kind === 'start' ? '任务开始提醒' : reminder.kind === 'due' ? '任务截止提醒' : '任务定时提醒' }];
    });
  }).sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}
