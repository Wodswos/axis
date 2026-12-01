import { useState } from 'react';
import { Bell, X } from 'lucide-react';
import { Button, Input, SelectField } from '@axis/ui';
import { useAxis } from '@axis/crdt';
import { newId, planTaskNotifications, type Task, type TaskReminder } from '@axis/core';

export function TaskReminders({ task }: { task: Task }) {
  const store = useAxis();
  const [adding, setAdding] = useState(false), [kind, setKind] = useState('due'), [minutes, setMinutes] = useState('0'), [date, setDate] = useState(''), [error, setError] = useState('');
  const reminders = task.reminders ?? [], plans = planTaskNotifications(store.userId, [task]);
  const add = () => {
    const at = new Date(date).getTime(), offset = Number(minutes);
    if (kind === 'absolute' ? !Number.isFinite(at) || at <= Date.now() : !Number.isInteger(offset) || offset < 0 || offset > 525600 || (kind === 'start' ? task.startAt == null : task.dueAt == null)) { setError(kind === 'absolute' ? '请选择未来的提醒时间。' : '请先设置对应日期，并填写有效的提前分钟数。'); return; }
    const reminder: TaskReminder = kind === 'absolute' ? { id: newId(), kind, at } : { id: newId(), kind: kind as 'start' | 'due', offsetMinutes: -offset };
    store.updateTask(task.id, { reminders: [...reminders, reminder] }); setAdding(false); setError('');
  };
  return <section aria-label="任务提醒" className="mb-4 space-y-2 text-xs">
    <div className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-2 text-muted"><Bell size={14} />提醒</span><Button variant="ghost" size="sm" disabled={reminders.length >= 8} onClick={() => { setKind(task.dueAt != null ? 'due' : task.startAt != null ? 'start' : 'absolute'); setAdding(value => !value); setError(''); }}>添加提醒</Button></div>
    {!reminders.length && !adding && <p className="text-muted">尚未设置提醒</p>}
    {reminders.map(reminder => {
      const plan = plans.find(value => value.key.includes(`:${reminder.id}:`));
      const label = reminder.kind === 'absolute' ? new Date(reminder.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : `${reminder.kind === 'start' ? '开始' : '截止'}${reminder.offsetMinutes === 0 ? '时' : reminder.offsetMinutes < 0 ? `前 ${-reminder.offsetMinutes} 分钟` : `后 ${reminder.offsetMinutes} 分钟`}`;
      return <div key={reminder.id} className="flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2 py-1"><span className="min-w-0 break-words tabular-nums">{label}{!plan && reminder.kind !== 'absolute' && <span className="text-muted"> · 等待对应日期</span>}</span><Button variant="ghost" size="sm" aria-label={`移除提醒 ${label}`} onClick={() => store.updateTask(task.id, { reminders: reminders.filter(value => value.id !== reminder.id) })}><X size={14} /></Button></div>;
    })}
    {adding && <div className="space-y-2 rounded-[var(--radius-md)] bg-[var(--bg-subtle)] p-3">
      <SelectField aria-label="提醒基准" value={kind} onValueChange={setKind} options={[{ value: 'start', label: '开始时间', disabled: task.startAt == null }, { value: 'due', label: '截止时间', disabled: task.dueAt == null }, { value: 'absolute', label: '自定义时间' }]} className="w-full" />
      {kind === 'absolute' ? <Input aria-label="自定义提醒时间" type="datetime-local" value={date} onChange={event => setDate(event.target.value)} className="min-w-0 w-full tabular-nums" /> : <label className="flex items-center gap-2">提前<Input aria-label="提前分钟数" type="number" min="0" max="525600" value={minutes} onChange={event => setMinutes(event.target.value)} className="min-w-0 flex-1 tabular-nums" />分钟</label>}
      {error && <p role="alert" className="text-[var(--status-danger)]">{error}</p>}
      <div className="flex gap-2"><Button size="sm" onClick={add}>保存提醒</Button><Button size="sm" variant="ghost" onClick={() => setAdding(false)}>取消</Button></div>
    </div>}
  </section>;
}
