import { shellQuote as q } from '../connections';
import { PANES_COMMAND } from '../workspaces/runtime';
import type { WorkspacePane } from '../../../../packages/core/src/index';

/** A session target for options needs a trailing colon on supported tmux versions. */
export function terminalScript(agentId: string, name: string, directory: string): string {
  const target = '=' + name + ':';
  return [
    'set -eu',
    'command -v tmux >/dev/null || { echo "打开持久终端需要在 Workspace 中安装 tmux" >&2; exit 1; }',
    `if tmux has-session -t ${q(target)} 2>/dev/null; then`,
    `  test "$(tmux show-options -qv -t ${q(target)} @nexus_agent)" = ${q(agentId)} || { echo "同名终端不属于此 Agent，请核对终端归属" >&2; exit 1; }`,
    'else',
    // Create and mark in one tmux command queue; never adopt an unmarked session.
    `  tmux new-session -d -s ${q(name)} -c ${q(directory)} \\; set-option -t ${q(target)} @nexus_agent ${q(agentId)}`,
    'fi',
    PANES_COMMAND.replace('list-panes -a', `list-panes -t ${q(target)}`),
  ].join('\n');
}

export function endTerminalScript(agentId: string, pane: WorkspacePane): string {
  const target = pane.sessionId + ':';
  return [
    'set -eu',
    `if tmux has-session -t ${q(target)} 2>/dev/null; then`,
    `  test "$(tmux display-message -p -t ${q(pane.id)} '#{pane_pid} #{pid} #{session_id}')" = ${q(`${pane.pid} ${pane.serverPid} ${pane.sessionId}`)} || { echo "终端进程已变化，未执行关闭" >&2; exit 1; }`,
    `  test "$(tmux show-options -qv -t ${q(target)} @nexus_agent)" = ${q(agentId)} || { echo "终端归属不匹配，未执行关闭" >&2; exit 1; }`,
    `  tmux kill-session -t ${q(target)}`,
    'fi',
  ].join('\n');
}
