import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification } from '@axis/core';

const api = vi.hoisted(() => vi.fn());
vi.mock('@axis/crdt', () => ({ apiRequest: api }));
import { initializeNotifications, mergeNotifications, markNotificationsRead, flushNotificationReads, useNotifications } from '../src/features/notifications/state';

const item = (id: number, key = 'occurrence'): AppNotification => ({ id, key, ownerId: 'alice', kind: 'task.reminder', title: 'Task', body: '', taskId: 'task', createdAt: Date.now(), expiresAt: Date.now() + 3600000 });
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  api.mockReset().mockResolvedValue({ data: {} });
  initializeNotifications('alice');
});

describe('notification read synchronization', () => {
  it('preserves offline reads across reload and server promotion, and retries an unsuccessful acknowledgement', async () => {
    mergeNotifications('alice', [item(-1)]);
    await markNotificationsRead('alice', [-1], false);
    initializeNotifications('alice');
    const remote = item(100);
    mergeNotifications('alice', [remote], { items: [remote], cursor: 100, unread: 1, hasMore: false });
    expect(useNotifications.getState().items[0].readAt).toBeTruthy();
    expect(useNotifications.getState().unread).toBe(0);
    api.mockRejectedValueOnce(new Error('offline'));
    await expect(flushNotificationReads('alice')).rejects.toThrow('offline');
    expect(useNotifications.getState().pendingReads.occurrence).toBeTruthy();
    await flushNotificationReads('alice');
    expect(JSON.parse(api.mock.calls.at(-1)![1].body).ids).toEqual([100]);
    expect(useNotifications.getState().pendingReads).toEqual({});
    expect(useNotifications.getState().unread).toBe(0);
  });

  it('does not let a delayed acknowledgement mutate another account', async () => {
    mergeNotifications('alice', [item(-1)]);
    await markNotificationsRead('alice', 'all', false);
    mergeNotifications('alice', [item(100)], { items: [item(100)], cursor: 100, unread: 1, hasMore: false });
    let finish!: (value: unknown) => void;
    api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = flushNotificationReads('alice');
    initializeNotifications('bob');
    finish({ data: {} }); await pending;
    expect(useNotifications.getState().owner).toBe('bob');
    expect(useNotifications.getState().items).toEqual([]);
  });

  it('keeps the server total when history is paginated and subtracts only acknowledged visible reads', async () => {
    const first = item(200);
    mergeNotifications('alice', [first], { items: [first], cursor: 200, unread: 150, hasMore: true });
    await markNotificationsRead('alice', [200], true);
    expect(useNotifications.getState().unread).toBe(149);
    const older = item(1, 'old');
    mergeNotifications('alice', [older], { items: [older], cursor: 200, unread: 149, hasMore: false }, true);
    expect(useNotifications.getState().items).toHaveLength(2);
    expect(useNotifications.getState().unread).toBe(149);
    expect(useNotifications.getState().hasMore).toBe(false);
  });
});
