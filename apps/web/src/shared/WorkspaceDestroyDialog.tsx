import React, { useEffect, useState } from 'react';
import { Button, Dialog, DialogContent } from '@nexus/ui';
import { currentStore, useNexus } from '@nexus/crdt';
import type { WorkspaceEnvironment } from '@nexus/core';
import { agentWorkspaceApi } from './agentWorkspaceApi';

const agentStates: Record<string, string> = { queued: '排队中', preparing: '准备中', starting: '启动中', idle: '等待指令', running: '进行中', waiting: '等待回复', failed: '失败', interrupted: '已中断', disconnected: '连接断开', stopped: '已结束' };

export function WorkspaceDestroyDialog({ environment, dataOnly = false, onClose, onDone }: {
  environment: WorkspaceEnvironment; dataOnly?: boolean; onClose: () => void; onDone: (value: WorkspaceEnvironment) => void;
}) {
  const store = useNexus();
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof agentWorkspaceApi.cleanupPlan>>>();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [stopAgents, setStopAgents] = useState(false), [deleteData, setDeleteData] = useState(false);
  useEffect(() => {
    let stale = false;
    void agentWorkspaceApi.cleanupPlan(environment.id).then(value => { if (!stale && currentStore() === store) setPlan(value); })
      .catch(reason => { if (!stale && currentStore() === store) setError(reason.message); });
    return () => { stale = true; };
  }, [environment.id, store]);
  const ephemeral = environment.managed && ['docker', 'kubernetes'].includes(environment.config.runtime) && (!environment.storage || environment.storage.kind === 'ephemeral');
  const hasAgents = plan?.agents.some(agent => agent.state !== 'stopped') ?? false;
  const removingData = dataOnly || deleteData;
  const blocked = removingData && !environment.dataClearedAt && !!(plan?.inspectionError || plan?.git?.dirty || plan?.git?.unpushed);
  const title = dataOnly ? environment.dataClearedAt ? '完成资源清理' : '删除 Workspace 数据' : environment.managed ? '销毁 Workspace' : '解除 Workspace 关联';
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const value = await agentWorkspaceApi.destroyEnvironment(environment.id, { stopAgents, deleteData: removingData });
      if (currentStore() === store) onDone(value);
    } catch (reason) {
      if (currentStore() === store) setError(reason instanceof Error ? reason.message : 'Workspace 清理失败');
    } finally { setBusy(false); }
  };
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent title={title} className="z-[70] max-h-[76dvh] overflow-y-auto" overlayClassName="z-[60]" aria-describedby="workspace-cleanup-description" data-task-detail-portal>
      <p id="workspace-cleanup-description" className="text-sm leading-7">
        {dataOnly ? '永久删除保留数据并清理剩余资源。对话和工作报告仍可查看。' : !environment.managed ? '解除 Nexus 中的关联。外部会话、容器和数据保持原样。' : ephemeral ? '销毁实例会同时删除临时存储数据，需要明确勾选确认。' : '销毁实例后保留持久化数据，也可以选择同时删除。对话和工作报告仍可查看。'}
      </p>
      <section aria-label="清理影响范围" className="mt-3 space-y-2 rounded-[var(--radius-lg)] bg-[var(--bg-subtle)] p-3 text-xs">
        <p>关联 Task：{plan?.taskIds.length ?? '读取中…'}</p>
        {!!plan?.terminals?.length && <p>同时结束 {plan.terminals.length} 个人工终端</p>}
        {plan?.agents.map(agent => <p key={agent.id}>{agent.name} · {agentStates[agent.state] ?? agent.state}</p>)}
        {plan?.git && <p>{plan.git.dirty ? '存在未提交修改' : '没有未提交修改'} · {plan.git.unpushed ? '存在未推送提交' : '没有未推送提交'}</p>}
        {plan?.inspectionError && <p>仓库检查：{plan.inspectionError}</p>}
      </section>
      <div className="mt-3 space-y-3 text-xs">
        {hasAgents && <label className="flex items-center gap-2"><input className="accent-[var(--accent-primary)]" type="checkbox" checked={stopAgents} onChange={e => setStopAgents(e.target.checked)} disabled={busy} />同时结束以上 Agent（保留对话和报告）</label>}
        {!dataOnly && environment.managed && <label className="flex items-center gap-2"><input className="accent-[var(--accent-primary)]" type="checkbox" checked={deleteData} onChange={e => setDeleteData(e.target.checked)} disabled={busy} />{ephemeral ? '确认同时删除临时存储中的数据' : '同时删除保留数据'}</label>}
        {blocked && <p role="alert" className="text-[var(--status-danger)]">请先保存并推送改动，或解决仓库检查失败后再删除数据。</p>}
        {error && <p role="alert" className="max-h-32 overflow-y-auto whitespace-pre-wrap text-[var(--status-danger)]">{error}</p>}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="danger" disabled={busy || !plan || (hasAgents && !stopAgents) || (ephemeral && !removingData) || blocked} onClick={() => void submit()}>
          {busy ? '正在清理…' : dataOnly ? '确认删除数据' : environment.managed ? '确认销毁' : '确认解除关联'}
        </Button>
      </div>
    </DialogContent>
  </Dialog>;
}
