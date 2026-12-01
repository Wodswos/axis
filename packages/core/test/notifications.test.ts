import { describe, expect, it } from 'vitest';
import { defaultNotificationPreferences, notificationQuiet, planTaskNotifications, validateNotificationPreferences, validateTaskReminders, type Task } from '../src/index';

const task: Task = { id: 'task', title: '提交报告', kind: 'todo', status: 'todo', parentId: null, order: 0, important: false, urgent: false, tags: [], ownerId: 'owner', createdAt: 1, updatedAt: 1, startAt: 2000000, dueAt: 5000000, reminders: [{ id: 'start', kind: 'start', offsetMinutes: -10 }, { id: 'due', kind: 'due', offsetMinutes: 0 }, { id: 'custom', kind: 'absolute', at: 6000000 }] };
describe('task notification plans', () => {
  it('keeps reminders explicit, resolves relative times and leaves absolute reminders unchanged on reschedule', () => {
    expect(planTaskNotifications('owner', [{ ...task, reminders: undefined }])).toEqual([]);
    const plans = planTaskNotifications('owner', [task]);
    expect(plans.map(p => p.at)).toEqual([1400000, 5000000, 6000000]);
    const moved = planTaskNotifications('owner', [{ ...task, dueAt: 7000000 }]);
    expect(moved.find(p => p.at === 6000000)?.key).toBe(plans[2].key);
    expect(moved.find(p => p.at === 7000000)?.key).not.toBe(plans[1].key);
    expect(planTaskNotifications('other', [task])[0].key).not.toBe(plans[0].key);
  });
  it('does not notify completed, deleted, project or structural tasks and handles missing bases', () => {
    for (const patch of [{ status: 'done' as const }, { status: 'archived' as const }, { deletedAt: 1 }, { project: true }, { kind: 'node' as const }]) expect(planTaskNotifications('owner', [{ ...task, ...patch }])).toEqual([]);
    expect(planTaskNotifications('owner', [{ ...task, startAt: null, dueAt: null }]).map(p => p.at)).toEqual([6000000]);
  });
  it('rejects malformed and duplicate reminders and safely ignores bad sync data', () => {
    for (const reminders of [null, [{ id: 'bad', kind: 'absolute', at: NaN }], [{ id: 'bad', kind: 'due', offsetMinutes: Infinity }], [task.reminders![0], task.reminders![0]], Array.from({ length: 9 }, (_, i) => ({ id: String(i), kind: 'absolute', at: 1 }))]) expect(() => validateTaskReminders(reminders)).toThrow();
    expect(planTaskNotifications('owner', [{ ...task, reminders: [{ id: 'bad', kind: 'absolute', at: NaN }] }])).toEqual([]);
  });
});
describe('notification quiet hours', () => {
  it('uses the saved IANA zone across midnight and permits the end boundary', () => {
    const prefs = { ...defaultNotificationPreferences(), quietStart: '22:00', quietEnd: '08:00', timeZone: 'Asia/Shanghai' };
    expect(notificationQuiet(prefs, Date.parse('2026-12-01T23:30:00+08:00'))).toBe(true);
    expect(notificationQuiet(prefs, Date.parse('2026-12-02T07:59:00+08:00'))).toBe(true);
    expect(notificationQuiet(prefs, Date.parse('2026-12-02T08:00:00+08:00'))).toBe(false);
    expect(() => validateNotificationPreferences({ ...prefs, quietEnd: '' })).toThrow();
    expect(() => validateNotificationPreferences({ ...prefs, timeZone: 'invalid' })).toThrow();
  });
});
