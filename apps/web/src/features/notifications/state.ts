import { create } from 'zustand';
import { apiRequest } from '@axis/crdt';
import { defaultNotificationPreferences, validateNotificationPreferences, type AppNotification, type NotificationPreferences } from '@axis/core';

export interface NotificationPage { items: AppNotification[]; unread: number; cursor: number; hasMore: boolean }
export interface DeliveryStatus { apns: boolean; fcm: boolean; desktop: string; webPush: boolean }
const storageKey = (owner: string, kind: string) => `axis:notifications:${encodeURIComponent(owner)}:${kind}`;
const displayed = new Map<string, number>();
export function hasDisplayed(key: string) {
  if (displayed.has(key)) return true;
  try { return !!localStorage.getItem(key); } catch { return false; }
}
export function rememberDisplayed(key: string) {
  displayed.set(key, Date.now());
  if (displayed.size > 10000) displayed.delete(displayed.keys().next().value!);
  try { localStorage.setItem(key, String(Date.now())); } catch { /* The in-memory receipt still prevents repeat alerts. */ }
}
export const notificationApi = async <T>(path: string, method = 'GET', body?: unknown): Promise<T> => (await apiRequest<{ data: T }>(`/api/notifications${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).data;
export function readPreferences(owner: string): NotificationPreferences {
  try { return validateNotificationPreferences(JSON.parse(localStorage.getItem(storageKey(owner, 'preferences')) ?? 'null')); } catch { return defaultNotificationPreferences(); }
}
export function deviceEnabled(owner: string) { try { return localStorage.getItem(storageKey(owner, 'enabled')) !== 'false'; } catch { return true; } }
export function installationId() {
  const key = 'axis:notification-installation';
  let id = localStorage.getItem(key);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(key, id); }
  return id;
}
export const useNotifications = create<{
  owner: string; items: AppNotification[]; cursor: number; unread: number; serverUnread: number; hasMore: boolean; preferences: NotificationPreferences;
  pendingReads: Record<string, number>; enabled: boolean; status: DeliveryStatus | null; error: string; revision: number;
}>(() => ({ owner: '', items: [], cursor: 0, unread: 0, serverUnread: 0, hasMore: false, preferences: defaultNotificationPreferences(), pendingReads: {}, enabled: true, status: null, error: '', revision: 0 }));
export function initializeNotifications(owner: string) {
  let items: AppNotification[] = [];
  try { const value = JSON.parse(localStorage.getItem(storageKey(owner, 'items')) ?? '[]'); if (Array.isArray(value)) items = value.filter(item => item.ownerId === owner && typeof item.key === 'string' && Number.isFinite(item.createdAt)).slice(0, 500); } catch { /* Offline cache is optional. */ }
  let pendingReads: Record<string, number> = {};
  try { const saved = JSON.parse(localStorage.getItem(storageKey(owner, 'pending-reads')) ?? '{}'); for (const [key, at] of Object.entries(saved)) if (typeof at === 'number' && at > Date.now() - 90 * 86400000) pendingReads[key] = at; } catch { /* Receipts are also preserved in the item cache. */ }
  useNotifications.setState({ owner, items, pendingReads, cursor: 0, unread: items.filter(item => !item.readAt).length, serverUnread: items.filter(item => item.id > 0 && !item.readAt).length, hasMore: false, preferences: readPreferences(owner), enabled: deviceEnabled(owner), status: null, error: '' });
}
export function mergeNotifications(owner: string, items: AppNotification[], page?: NotificationPage, older = false) {
  const state = useNotifications.getState(); if (state.owner !== owner) return;
  const values = new Map(state.items.map(item => [item.key, item]));
  const pendingReads = { ...state.pendingReads };
  for (const item of items) {
    if (item.ownerId !== owner) continue;
    const previous = values.get(item.key);
    if (page && item.readAt) delete pendingReads[item.key];
    else if (page && previous?.readAt) pendingReads[item.key] = previous.readAt;
    const readAt = item.readAt ?? pendingReads[item.key] ?? previous?.readAt;
    values.set(item.key, previous && previous.id > 0 && item.id < 0 ? previous : readAt ? { ...item, readAt } : item);
  }
  const next = [...values.values()].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  const serverUnread = page?.unread ?? state.serverUnread;
  const pendingServer = next.filter(item => item.id > 0 && pendingReads[item.key]).length;
  useNotifications.setState({ items: next, pendingReads, serverUnread, unread: Math.max(0, serverUnread - pendingServer) + next.filter(item => item.id < 0 && !item.readAt).length, ...(page ? { cursor: Math.max(page.cursor, state.cursor), ...(older || state.cursor === 0 ? { hasMore: page.hasMore } : {}) } : {}) });
  try { localStorage.setItem(storageKey(owner, 'items'), JSON.stringify(next.slice(0, 500))); localStorage.setItem(storageKey(owner, 'pending-reads'), JSON.stringify(pendingReads)); } catch { /* Keep in memory. */ }
}
export function setPreferences(owner: string, preferences: NotificationPreferences) {
  if (useNotifications.getState().owner !== owner) return;
  useNotifications.setState({ preferences });
  try { localStorage.setItem(storageKey(owner, 'preferences'), JSON.stringify(preferences)); } catch { /* Keep in memory. */ }
}
export function setDeviceEnabled(owner: string, enabled: boolean) {
  if (useNotifications.getState().owner !== owner) return;
  useNotifications.setState({ enabled });
  try { localStorage.setItem(storageKey(owner, 'enabled'), String(enabled)); } catch { /* Keep in memory. */ }
}
export async function markNotificationsRead(owner: string, ids: number[] | 'all', authed: boolean) {
  const state = useNotifications.getState(); if (state.owner !== owner) return;
  if (authed) await notificationApi('/read', 'POST', { ids: ids === 'all' ? ids : ids.filter(id => id > 0), through: state.cursor });
  if (useNotifications.getState().owner !== owner) return;
  useNotifications.setState(current => ({ serverUnread: ids === 'all' ? 0 : Math.max(0, current.serverUnread - current.items.filter(item => item.id > 0 && !item.readAt && ids.includes(item.id)).length) }));
  const pendingReads = { ...useNotifications.getState().pendingReads };
  for (const item of state.items) if (item.id < 0 && (ids === 'all' || ids.includes(item.id))) pendingReads[item.key] = Date.now();
  useNotifications.setState({ pendingReads });
  const items = useNotifications.getState().items.map(item => (ids === 'all' ? item.id <= state.cursor : ids.includes(item.id)) ? { ...item, readAt: Date.now() } : item);
  mergeNotifications(owner, items);
  useNotifications.setState(s => ({ revision: s.revision + 1 }));
}
export function refreshNotifications() { useNotifications.setState(state => ({ revision: state.revision + 1 })); }

/** Promote offline read receipts once the server assigns an occurrence ID. Retry on the next poll. */
export async function flushNotificationReads(owner: string) {
  const state = useNotifications.getState(); if (state.owner !== owner) return;
  const pending = state.items.filter(item => item.id > 0 && state.pendingReads[item.key]).slice(0, 100);
  if (!pending.length) return;
  await notificationApi('/read', 'POST', { ids: pending.map(item => item.id) });
  if (useNotifications.getState().owner !== owner) return;
  const current = useNotifications.getState(), pendingReads = { ...current.pendingReads };
  let acknowledged = 0;
  for (const item of pending) if (pendingReads[item.key]) { delete pendingReads[item.key]; acknowledged++; }
  useNotifications.setState({ pendingReads, serverUnread: Math.max(0, current.serverUnread - acknowledged) });
  mergeNotifications(owner, []);
}
