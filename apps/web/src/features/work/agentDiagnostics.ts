/** Terminal escape sequences are meaningful in a terminal, not in a text log. */
export function readableAgentLog(text: string): string {
  return text
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

/** Only fold transient errors after a later successful run or native session handshake. */
export function historicalConnectionDiagnostic(item: { kind: string; text: string; createdAt: number; updatedAt: number }, lastRecoveryAt: number) {
  return item.kind === 'error' && Number.isFinite(lastRecoveryAt) && Math.max(item.createdAt, item.updatedAt) < lastRecoveryAt &&
    /SSH 请求过多|SSH 等待队列已满|SSH 执行排队超时/.test(readableAgentLog(item.text));
}

export function agentDiagnostic(text: string) {
  const log = readableAgentLog(text);
  if (/SSH 请求过多|SSH 等待队列已满|SSH 执行排队超时/.test(log))
    return { log, title: "SSH 操作暂时繁忙", hint: "这是 Nexus 到执行主机的命令并发限制，不是模型额度限制，也不代表远端 Agent 已停止。" };
  if (/you[’']ve hit your usage limit|usage limit reached|insufficient_quota/i.test(log))
    return { log, title: "模型账号额度已用尽", hint: "本次执行已停止。请检查执行主机上 Codex 登录账号的额度与恢复时间；恢复后发送消息继续，不会自动重发旧指令。" };
  if (
    /failed to (?:refresh available models|initialize model catalog).*timed out/i.test(
      log,
    )
  )
    return {
      log,
      title: "模型列表连接超时",
      hint: "检查 Codex 所在执行环境的网络与代理。模型列表刷新失败本身不等于会话启动失败。",
    };
  if (/Reconnecting\.\.\. waiting for network/i.test(log))
    return {
      log,
      title: "Codex 正在等待网络恢复",
      hint: "请检查执行环境能否访问模型服务，以及 Agent 进程是否加载了代理配置。",
    };
  return { log, title: "诊断日志", hint: undefined };
}

/** Keep every raw entry, but show repeated known diagnostics only once. */
export function groupAgentDiagnostics<T extends { id: string; text: string }>(items: T[]) {
  const groups = new Map<string, { key: string; title: string; hint: string | undefined; items: T[] }>();
  for (const item of items) {
    const diagnostic = agentDiagnostic(item.text);
    const key = diagnostic.hint ? diagnostic.title : item.id;
    const group = groups.get(key) ?? { key, title: diagnostic.title, hint: diagnostic.hint, items: [] };
    group.items.push(item); groups.set(key, group);
  }
  return [...groups.values()];
}
