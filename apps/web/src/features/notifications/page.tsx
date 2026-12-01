import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Bell } from 'lucide-react';
import { Button } from '@axis/ui';
import { useAxis } from '@axis/crdt';
import { newId, type AppNotification } from '@axis/core';
import { useAuth } from '../../app/auth';
import { useUI } from '../../state/ui';
import { flushNotificationReads, markNotificationsRead, mergeNotifications, notificationApi, refreshNotifications, useNotifications, type NotificationPage } from './state';

export default function NotificationsPage() {
  const state = useNotifications(), store = useAxis(), auth = useAuth(), navigate = useNavigate();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const items = state.owner === store.userId ? state.items : [];
  const action = async (operation: () => Promise<unknown>) => { setBusy(true); setError(''); try { await operation(); } catch { setError('操作未保存，请检查网络后重试。'); } finally { setBusy(false); } };
  const open = (item: AppNotification) => {
    if (item.agentId) navigate(`/work/agents/${encodeURIComponent(item.agentId)}`);
    else if (item.taskId && store.getData().tasks.some(task => task.id === item.taskId && !task.deletedAt)) useUI.getState().selectTask(item.taskId);
    else { setError('对应任务已移除。'); return; }
    void action(() => markNotificationsRead(store.userId, [item.id], auth.phase === 'authed'));
  };
  return <div className="mx-auto w-full max-w-3xl p-4 md:p-6">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><h1 className="flex items-center gap-2 text-lg font-semibold"><Bell size={18} />通知<span className="ui-count tabular-nums">{state.unread > 999 ? '999+' : state.unread}</span></h1><div className="flex gap-2"><Button size="sm" variant="secondary" disabled={busy || !state.unread} onClick={() => void action(() => markNotificationsRead(store.userId, 'all', auth.phase === 'authed'))}>全部已读</Button><Link to="/settings" className="inline-flex items-center text-xs text-muted underline underline-offset-2">通知设置</Link></div></div>
    {auth.phase !== 'authed' && <p className="mb-4 text-xs text-muted">当前显示本地提醒；登录后接收 Agent 作业通知。</p>}
    {error && <p role="alert" className="mb-4 text-sm text-[var(--status-danger)]">{error}</p>}
    {!items.length && <div className="py-12 text-center text-sm text-muted">暂无通知。任务到时或 Agent 有新进展时会显示在这里。</div>}
    <div className="space-y-2">{items.map(item => <article key={item.key} className={`rounded-[var(--radius-md)] p-3 ${item.readAt ? '' : 'bg-[var(--bg-subtle)]'}`}>
      <button className="block w-full min-w-0 rounded-[var(--radius-sm)] text-left hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]" onClick={() => open(item)}>
        <div className="flex items-start gap-2">{!item.readAt && <span aria-label="未读" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" />}<span title={item.title} className="line-clamp-2 min-w-0 break-words text-sm font-medium [overflow-wrap:anywhere]">{item.title}</span></div>
        <p className="mt-1 line-clamp-3 break-words text-xs leading-5 text-muted [overflow-wrap:anywhere]">{item.body}</p>
        <time className="mt-2 block text-micro tabular-nums text-muted">{new Date(item.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</time>
      </button>
      <div className="mt-2 flex gap-2">{!item.readAt && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void action(() => markNotificationsRead(store.userId, [item.id], auth.phase === 'authed'))}>标为已读</Button>}{item.kind === 'task.reminder' && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void action(async () => {
        const task = store.getData().tasks.find(value => value.id === item.taskId && !value.deletedAt && !['done', 'archived'].includes(value.status));
        if (!task || (task.reminders?.length ?? 0) >= 8) { setError('任务已结束或提醒数量已达上限。'); return; }
        store.updateTask(task.id, { reminders: [...task.reminders ?? [], { id: newId(), kind: 'absolute', at: Date.now() + 600000 }] });
        await markNotificationsRead(store.userId, [item.id], auth.phase === 'authed');
      })}>10 分钟后提醒</Button>}</div>
    </article>)}</div>
    {state.hasMore && auth.phase === 'authed' && <Button variant="secondary" size="sm" className="mt-4" disabled={busy} onClick={() => void action(async () => {
      const before = Math.min(...items.filter(item => item.id > 0).map(item => item.id));
      const page = await notificationApi<NotificationPage>(`?before=${before}`); mergeNotifications(store.userId, page.items, page, true); await flushNotificationReads(store.userId);
    })}>加载更早通知</Button>}
    <Button variant="ghost" size="sm" className="mt-4" disabled={busy} onClick={refreshNotifications}>刷新</Button>
  </div>;
}
