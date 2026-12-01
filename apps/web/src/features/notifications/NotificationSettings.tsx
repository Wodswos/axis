import { useEffect, useState } from 'react';
import { Button, Input } from '@axis/ui';
import { useAxis } from '@axis/crdt';
import { NOTIFICATION_KINDS, validateNotificationPreferences, type NotificationKind } from '@axis/core';
import { androidExactReminders, openAndroidExactReminderSettings, desktopNotifSupported, mobilePlatform, pushSupported, requestPushPermission } from '@axis/platform';
import { useAuth } from '../../app/auth';
import { installationId, notificationApi, refreshNotifications, setDeviceEnabled, setPreferences, useNotifications } from './state';

const labels: Record<NotificationKind, string> = { 'task.reminder': '任务到时', 'agent.completed': 'Agent 作业完成', 'agent.stage': 'Agent 阶段成果', 'agent.input': '等待回答或授权', 'agent.failed': 'Agent 执行失败' };
export function NotificationSettings() {
  const state = useNotifications(), store = useAxis(), auth = useAuth();
  const [exact, setExact] = useState('unsupported');
  useEffect(() => { let active = true; const refresh = () => { void androidExactReminders().then(value => { if (active) setExact(value); }); }; refresh(); window.addEventListener('focus', refresh); return () => { active = false; window.removeEventListener('focus', refresh); }; }, []);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [editingQuiet, setEditingQuiet] = useState(false), [quietStart, setQuietStart] = useState(''), [quietEnd, setQuietEnd] = useState('');
  const save = async (value: typeof state.preferences) => {
    setBusy(true); setMessage('');
    try { const preferences = validateNotificationPreferences(value); if (auth.phase === 'authed') await notificationApi('/preferences', 'PUT', preferences); setPreferences(store.userId, preferences); setEditingQuiet(false); }
    catch (error) { setMessage(error instanceof Error ? error.message : '设置未保存'); }
    finally { setBusy(false); }
  };
  return <div className="mt-4 space-y-4 text-xs">
    <label className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--accent-primary)]" checked={state.enabled} disabled={busy} onChange={event => {
      const enabled = event.target.checked; setBusy(true); setMessage('');
      void (async () => {
        try { if (!enabled && auth.phase === 'authed' && pushSupported()) await notificationApi(`/devices/${installationId()}`, 'DELETE'); setDeviceEnabled(store.userId, enabled); }
        catch { setMessage('设备设置未保存，请恢复网络后重试。'); } finally { setBusy(false); }
      })();
    }} />在本设备接收任务与 Agent 系统通知</label>
    <fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-muted">通知分类</legend>{NOTIFICATION_KINDS.map(kind => <label key={kind} className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--accent-primary)]" checked={state.preferences.categories[kind]} onChange={event => void save({ ...state.preferences, categories: { ...state.preferences.categories, [kind]: event.target.checked } })} />{labels[kind]}</label>)}</fieldset>
    <label className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--accent-primary)]" checked={state.preferences.preview} disabled={busy} onChange={event => void save({ ...state.preferences, preview: event.target.checked })} />在系统通知中显示标题与内容预览</label>
    <div className="space-y-2"><div className="flex items-center justify-between gap-2"><span>免打扰 <span className="tabular-nums text-muted">{state.preferences.quietStart ? `${state.preferences.quietStart}–${state.preferences.quietEnd}` : '未开启'}</span></span><Button variant="ghost" size="sm" disabled={busy} onClick={() => { setQuietStart(state.preferences.quietStart || '22:00'); setQuietEnd(state.preferences.quietEnd || '08:00'); setEditingQuiet(true); }}>设置时段</Button></div>
      {editingQuiet && <div className="flex flex-wrap items-center gap-2"><Input aria-label="免打扰开始" type="time" value={quietStart} onChange={event => setQuietStart(event.target.value)} className="w-28 tabular-nums" /><span>至</span><Input aria-label="免打扰结束" type="time" value={quietEnd} onChange={event => setQuietEnd(event.target.value)} className="w-28 tabular-nums" /><Button size="sm" disabled={busy} onClick={() => void save({ ...state.preferences, quietStart, quietEnd, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })}>保存时段</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => void save({ ...state.preferences, quietStart: '', quietEnd: '' })}>关闭免打扰</Button></div>}
      {state.preferences.quietStart && <p className="text-muted">时区：{state.preferences.timeZone}。时段内保留通知记录，不弹系统提醒。</p>}
    </div>
    {desktopNotifSupported() && <p className="leading-5 text-muted">关闭窗口后应用留在菜单栏／托盘接收提醒；选择“退出 Axis”后暂停接收。</p>}
    {exact === 'denied' && <div className="space-y-2"><p className="text-muted">系统未允许精确定时，任务提醒可能延迟。</p><Button size="sm" variant="secondary" onClick={() => void openAndroidExactReminderSettings().catch(() => setMessage('请在系统设置中允许精确闹钟。'))}>设置精确提醒权限</Button></div>}
    {auth.phase === 'authed' && <div className="space-y-2 text-muted"><p>iOS 远程推送：{state.status ? state.status.apns ? '服务端已配置' : '尚未配置 APNs' : '正在检查'}</p><p>Android 远程推送：{state.status ? state.status.fcm ? '服务端已配置' : '尚未配置 FCM' : '正在检查'}</p>{pushSupported() && <Button size="sm" variant="secondary" disabled={busy || !state.enabled} onClick={async () => { setBusy(true); try { await requestPushPermission(); refreshNotifications(); } catch { setMessage('推送授权失败，请检查系统设置。'); } finally { setBusy(false); } }}>启用{mobilePlatform() === 'ios' ? ' iPhone ' : '手机'}远程通知</Button>}</div>}
    {(message || state.error) && <p role="alert" className="text-[var(--status-danger)]">{message || state.error}</p>}
  </div>;
}
