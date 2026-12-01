import { useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { useAxis, useAxisData } from '@axis/crdt';
import { notificationQuiet, planTaskNotifications, type AppNotification, type NotificationKind } from '@axis/core';
import { desktopNotifSupported, nativeNotifSupported, onTaskNotificationAction, reconcileTaskNotifications, showNotification, listenPush, onNotifPermissionChange, type PushAction } from '@axis/platform';
import { Button } from '@axis/ui';
import { useAuth } from '../../app/auth';
import { useUI } from '../../state/ui';
import { flushNotificationReads, initializeNotifications, installationId, mergeNotifications, notificationApi, readPreferences, setPreferences, useNotifications, refreshNotifications, hasDisplayed, rememberDisplayed, type NotificationPage, type DeliveryStatus } from './state';

export function NotificationHost() {
  const store = useAxis(), data = useAxisData(), auth = useAuth(), navigate = useNavigate(), location = useLocation();
  const state = useNotifications(), [now, setNow] = useState(Date.now), [permissionRevision, setPermissionRevision] = useState(0);
  const [toast, setToast] = useState<PushAction | null>(null);
  const pollCursor = useRef<number | undefined>(undefined);
  const route = useRef(location.pathname); route.current = location.pathname;
  const open = useRef((value: { ownerId: string; agentId?: string; taskId?: string }) => {
    if (value.ownerId !== store.userId) return;
    if (value.agentId) navigate(`/work/agents/${encodeURIComponent(value.agentId)}`);
    else if (value.taskId && store.getData().tasks.some(task => task.id === value.taskId && !task.deletedAt)) useUI.getState().selectTask(value.taskId);
  });
  open.current = value => {
    if (value.ownerId !== store.userId) return;
    if (value.agentId) navigate(`/work/agents/${encodeURIComponent(value.agentId)}`);
    else if (value.taskId && store.getData().tasks.some(task => task.id === value.taskId && !task.deletedAt)) useUI.getState().selectTask(value.taskId);
  };
  useEffect(() => {
    if (!desktopNotifSupported() || !navigator.locks) return;
    const abort = new AbortController();
    let release: (() => void) | undefined;
    void navigator.locks.request('axis-desktop-notification-lifetime', { signal: abort.signal }, () => new Promise<void>(resolve => { release = resolve; })).catch(() => {});
    return () => { release?.(); abort.abort(); };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const openCenter = () => navigate('/notifications');
    window.addEventListener('axis:open-notifications', openCenter);
    return () => window.removeEventListener('axis:open-notifications', openCenter);
  }, [navigate]);
  useEffect(() => {
    pollCursor.current = undefined;
    initializeNotifications(store.userId);
    const update = () => setNow(Date.now());
    const timer = setInterval(update, 10000);
    const removePermission = onNotifPermissionChange(() => { setPermissionRevision(value => value + 1); update(); });
    window.addEventListener('focus', update); document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); removePermission(); window.removeEventListener('focus', update); document.removeEventListener('visibilitychange', update); };
  }, [store]);
  useEffect(() => {
    let active = true;
    const owner = store.userId;
    const display = async (notification: AppNotification) => {
      const receipt = `axis:notification-receipt:${owner}:${notification.key}`;
      const run = async () => {
        if (!active || useNotifications.getState().owner !== owner) return;
        if (hasDisplayed(receipt)) return;
        const current = useNotifications.getState();
        const watching = !document.hidden && notification.agentId && route.current === `/work/agents/${encodeURIComponent(notification.agentId)}`;
        if (notification.readAt || current.items.find(item => item.key === notification.key)?.readAt || notification.expiresAt <= Date.now() || !current.enabled || !current.preferences.categories[notification.kind] || notificationQuiet(current.preferences, Date.now()) || notificationQuiet(current.preferences, notification.createdAt) || watching) return;
        if (await showNotification(current.preferences.preview ? notification.title : 'Axis · 新通知', current.preferences.preview ? notification.body : '打开 Axis 查看提醒与作业进展。', notification.key, () => { if (active) open.current(notification); }, () => active && useNotifications.getState().owner === owner)) {
          rememberDisplayed(receipt);
        }
      };
      if (navigator.locks) await navigator.locks.request(receipt, run); else await run();
    };
    const process = async () => {
      const plans = planTaskNotifications(owner, store.getData().tasks);
      for (const plan of plans) if (plan.at <= Date.now() && plan.at >= Date.now() - 3600000) {
        const notification: AppNotification = { id: -Math.abs([...plan.key].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 1)), ownerId: owner, key: plan.key, kind: 'task.reminder', title: plan.title, body: plan.body, taskId: plan.taskId, createdAt: plan.at, expiresAt: plan.at + 3600000 };
        mergeNotifications(owner, [notification]);
        if (!nativeNotifSupported()) await display(notification);
      }
    };
    void process();
    return () => { active = false; };
  }, [store, data.tasks, now]);
  useEffect(() => {
    if (state.owner !== store.userId || !nativeNotifSupported()) return;
    const preferences = state.preferences;
    const plans = state.enabled && preferences.categories['task.reminder'] ? planTaskNotifications(store.userId, data.tasks).filter(plan => plan.at >= now - 3600000 && !notificationQuiet(preferences, plan.at) && !notificationQuiet(preferences, Math.max(plan.at, now))).map(plan => ({ ...plan, at: Math.max(plan.at, now + 1000), ...(preferences.preview ? {} : { title: 'Axis · 任务提醒', body: '打开 Axis 查看任务。' }) })) : [];
    void reconcileTaskNotifications(store.userId, plans).catch(() => { useNotifications.setState({ error: '系统定时提醒暂未更新，请检查通知权限。' }); });
  }, [store, data.tasks, now, state.enabled, state.preferences, state.owner, permissionRevision]);
  useEffect(() => {
    let active = true, remove: (() => void) | undefined;
    void onTaskNotificationAction(value => { if (active) open.current(value); }).then(cleanup => { if (active) remove = cleanup; else cleanup(); });
    return () => { active = false; remove?.(); void reconcileTaskNotifications(null, []).catch(() => {}); };
  }, [store]);
  useEffect(() => {
    if (auth.phase !== 'authed') return;
    const owner = store.userId;
    let active = true, busy = false, cursor = pollCursor.current, polls = 0;
    const poll = async () => {
      if (!active || busy) return; busy = true;
      try {
        const page = await notificationApi<NotificationPage>(cursor === undefined ? '' : `?after=${cursor}`);
        if (!active) return;
        mergeNotifications(owner, page.items, page);
        const current = useNotifications.getState();
        if (!nativeNotifSupported()) for (const item of page.items) {
          if (!active || item.kind === 'task.reminder' || item.readAt || item.createdAt < Date.now() - (cursor === undefined ? 60000 : 3600000) || item.expiresAt <= Date.now() || !current.enabled || !current.preferences.categories[item.kind] || notificationQuiet(current.preferences, Date.now()) || !document.hidden && route.current === `/work/agents/${item.agentId}`) continue;
          const receipt = `axis:notification-receipt:${owner}:${item.key}`;
          const show = async () => {
            if (!active) return;
            if (hasDisplayed(receipt)) return;
            if (await showNotification(current.preferences.preview ? item.title : 'Axis · 新通知', current.preferences.preview ? item.body : '打开 Axis 查看作业进展。', item.key, () => { if (active) open.current(item); }, () => active && useNotifications.getState().owner === owner)) rememberDisplayed(receipt);
          };
          if (navigator.locks) await navigator.locks.request(receipt, show); else await show();
        }
        const initial = cursor === undefined;
        pollCursor.current = cursor = page.cursor;
        await flushNotificationReads(owner);
        // Refresh read state only after draining incremental pages. Never advance the
        // incremental cursor from this snapshot: newer events may arrive between calls.
        if (!initial && !page.hasMore && ++polls % 6 === 0) {
          const latest = await notificationApi<NotificationPage>('');
          if (active) mergeNotifications(owner, latest.items, latest);
          const preferences = await notificationApi<ReturnType<typeof readPreferences>>('/preferences');
          if (active) setPreferences(owner, preferences);
        }
      } catch { /* Offline cache and scheduled notifications remain usable. */ }
      finally { busy = false; }
    };
    void notificationApi<DeliveryStatus>('/status').then(status => { if (active) useNotifications.setState({ status }); }).catch(() => {});
    void notificationApi<ReturnType<typeof readPreferences>>('/preferences').then(preferences => { if (active) setPreferences(owner, preferences); }).catch(() => {});
    void poll();
    const timer = setInterval(() => { void poll(); }, 10000);
    const wake = () => { void poll(); };
    window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake); };
  }, [store, auth.phase, state.revision]);
  useEffect(() => {
    if (auth.phase !== 'authed' || !state.enabled || state.owner !== store.userId) return;
    let active = true, remove: (() => void) | undefined;
    void listenPush({
      register: (token, provider) => {
        if (!active) return;
        void notificationApi(`/devices/${installationId()}`, 'PUT', { token, provider, environment: import.meta.env.VITE_AXIS_APNS_ENVIRONMENT === 'production' ? 'production' : 'development' }).then(() => { if (active) useNotifications.setState({ error: '' }); }).catch(() => { if (active) useNotifications.setState({ error: '推送设备登记失败，恢复网络后重新打开应用重试。' }); });
      },
      open: value => { if (active && value.ownerId === store.userId) { open.current(value); refreshNotifications(); } },
      received: value => {
        if (!active || value.ownerId !== store.userId) return;
        refreshNotifications();
        const current = useNotifications.getState();
        const receipt = value.key ? `axis:notification-receipt:${store.userId}:${value.key}` : undefined;
        if (value.kind && current.preferences.categories[value.kind as NotificationKind] === false || receipt && hasDisplayed(receipt)) return;
        if (!document.hidden && current.enabled && !notificationQuiet(current.preferences, Date.now()) && (!value.agentId || route.current !== `/work/agents/${value.agentId}`)) {
          setToast(value);
          if (receipt) rememberDisplayed(receipt);
        }
      },
      error: error => { if (active) useNotifications.setState({ error }); },
    }).then(cleanup => { if (active) remove = cleanup; else cleanup(); }).catch(() => { if (active) useNotifications.setState({ error: '当前安装包尚未启用远程推送。' }); });
    return () => { active = false; remove?.(); };
  }, [store, auth.phase, state.owner, state.enabled, permissionRevision]);
  return toast ? <div role="status" className="fixed inset-x-4 bottom-20 z-50 mx-auto flex max-w-sm items-center gap-3 rounded-[var(--radius-lg)] bg-[var(--bg-canvas)] p-4 shadow-[var(--shadow-md)]"><button className="min-w-0 flex-1 rounded-[var(--radius-sm)] text-left text-sm hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]" onClick={() => { open.current(toast); setToast(null); }}>Agent 有新进展，点击查看</button><Button variant="ghost" size="sm" onClick={() => setToast(null)}>关闭</Button></div> : null;
}
