import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { CanvasAddon } from '@xterm/addon-canvas';
import '@xterm/xterm/css/xterm.css';
import { Button, Dialog, DialogContent, Textarea } from '@nexus/ui';
import { apiRequest, currentStore, socketUrl, useNexus } from '@nexus/crdt';
import type { WorkspacePane } from '@nexus/core';
import { TerminalAppearanceControl, useTerminalAppearance } from './terminalAppearance';

/** Closing the viewer only detaches the PTY; it never ends its remote tmux session. */
export default function WorkspaceTerminal({ environmentId, pane, onClose, embedded = false }: { environmentId: string; pane: WorkspacePane; onClose?: () => void; embedded?: boolean }) {
  const store = useNexus();
  const appearance = useTerminalAppearance();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const terminal = useRef<XTerm | null>(null), socket = useRef<WebSocket | null>(null), ready = useRef(false);
  const [status, setStatus] = useState('正在连接…'), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [pasteOpen, setPasteOpen] = useState(false), [pasteDraft, setPasteDraft] = useState('');
  useEffect(() => { if (terminal.current) terminal.current.options.theme = appearance.theme; }, [appearance.theme]);
  useEffect(() => {
    if (!box) return;
    let disposed = false, generation = 0, dimensions = { cols: 0, rows: 0 };
    let resizeTimer: ReturnType<typeof setTimeout> | undefined, reconnectTimer: ReturnType<typeof setTimeout> | undefined, stableTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnects = 0;
    const active = () => !disposed && currentStore() === store;
    const term = new XTerm({ fontSize: 13, fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, monospace", cursorBlink: true, convertEol: false, rightClickSelectsWord: true, macOptionClickForcesSelection: true, theme: appearance.theme });
    const fit = new FitAddon(); term.loadAddon(fit); term.open(box);
    try { term.loadAddon(new CanvasAddon()); } catch { /* DOM renderer remains available. */ }
    fit.fit(); terminal.current = term;
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown') return true;
      const key = event.key.toLowerCase();
      if (key === 'c' && (event.metaKey || (event.ctrlKey && (event.shiftKey || term.hasSelection())))) {
        event.preventDefault(); event.stopPropagation(); void copy(); return false;
      }
      // Let the browser deliver a real paste event, including on public HTTP.
      if ((key === 'v' && (event.metaKey || event.ctrlKey)) || (key === 'insert' && event.shiftKey)) {
        event.stopPropagation(); return false;
      }
      return true;
    });
    const reconnect = () => {
      if (!active() || reconnectTimer) return;
      if (reconnects >= 5) { setStatus('连接未恢复，请手动重连'); return; }
      const delay = Math.min(30000, 2000 * 2 ** reconnects++);
      setStatus(`连接中断，${delay / 1000} 秒后重连`);
      reconnectTimer = setTimeout(() => { reconnectTimer = undefined; if (active()) void connect(); }, delay);
    };
    const connect = async () => {
      clearTimeout(stableTimer); clearTimeout(reconnectTimer); reconnectTimer = undefined;
      const attempt = ++generation;
      ready.current = false; socket.current?.close(); socket.current = null;
      setStatus('正在连接…'); setError('');
      try {
        const { ticket } = await apiRequest<{ ticket: string }>(`/api/auth/ticket?userId=${encodeURIComponent(store.userId)}&purpose=workspace-terminal`);
        if (!active() || generation !== attempt) return;
        fit.fit(); dimensions = { cols: term.cols, rows: term.rows };
        const params = new URLSearchParams({ ticket, environmentId, pane: pane.id, cols: String(term.cols), rows: String(term.rows) });
        const ws = new WebSocket(`${socketUrl('/api/workspace-terminal/attach')}?${params}`);
        ws.binaryType = 'arraybuffer'; socket.current = ws;
        const current = () => active() && generation === attempt;
        let ended = false;
        // A new attachment redraws the same tmux screen; never append it as a transcript.
        term.reset();
        ws.onopen = () => { if (current()) ws.send(JSON.stringify({ type: 'start' })); else ws.close(); };
        ws.onmessage = (event) => {
          if (!current()) return;
          if (typeof event.data !== 'string') { term.write(new Uint8Array(event.data)); return; }
          try {
            const message = JSON.parse(event.data) as { type: string; reason?: string; retryable?: boolean };
            if (message.type === 'ready') { ready.current = true; setStatus('已连接'); if (!embedded) term.focus(); stableTimer = setTimeout(() => { reconnects = 0; }, 30000); }
            if (message.type === 'exit') { ended = true; ready.current = false; clearTimeout(stableTimer); setStatus('连接已结束'); setError(message.reason ?? '远端会话已退出'); if (message.retryable) reconnect(); }
          } catch { term.write(event.data); }
        };
        ws.onclose = (event) => { if (current()) { ready.current = false; clearTimeout(stableTimer); if (!ended) { setStatus('已断开'); if (event.code !== 1000 && event.code !== 1008) reconnect(); } } };
        ws.onerror = () => { if (current()) { ready.current = false; setError('连接失败，请检查 Workspace 状态后重连。'); } };
      } catch (reason) { if (active() && generation === attempt) { setStatus('连接失败'); setError(reason instanceof Error ? reason.message : '连接失败'); } }
    };
    const input = term.onData((text) => {
      if (!active() || !ready.current || socket.current?.readyState !== WebSocket.OPEN) return;
      const bytes = new TextEncoder().encode(text);
      // A large paste must not exceed the server's per-frame WebSocket limit.
      for (let offset = 0; offset < bytes.length; offset += 32768) socket.current.send(bytes.subarray(offset, offset + 32768));
    });
    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!active()) return;
        fit.fit();
        if (ready.current && (dimensions.cols !== term.cols || dimensions.rows !== term.rows)) void connect();
      }, 750);
    });
    observer.observe(box); void connect();
    return () => { disposed = true; ready.current = false; generation++; clearTimeout(resizeTimer); clearTimeout(reconnectTimer); clearTimeout(stableTimer); observer.disconnect(); input.dispose(); socket.current?.close(); socket.current = null; terminal.current = null; term.dispose(); };
  }, [store, environmentId, pane.id, retry, box]);
  const sendKey = (text: string) => { if (currentStore() === store && ready.current && socket.current?.readyState === WebSocket.OPEN) socket.current.send(text); terminal.current?.focus(); };
  const copy = async () => {
    const text = terminal.current?.getSelection(); if (!text) { setStatus('请先拖选文字；Mac 可按住 ⌥，其他系统按住 Shift 强制选择'); return; }
    if (currentStore() !== store) return;
    try {
      let copied = false;
      try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); copied = true; } } catch { /* Try the user-initiated HTTP-compatible fallback. */ }
      if (currentStore() !== store) return;
      if (!copied) {
        const input = document.createElement('textarea'); input.value = text; input.setAttribute('aria-label', '复制终端选区');
        input.style.cssText = 'position:absolute;opacity:0;pointer-events:none';
        // Keep the fallback inside the dialog's focus scope.
        (box ?? document.body).appendChild(input);
        try { input.focus(); input.select(); copied = document.execCommand('copy'); }
        finally { input.remove(); terminal.current?.focus(); }
      }
      if (!copied) throw new Error('copy failed');
      setError('');
      setStatus('已复制选区');
    } catch { setError('无法复制，请检查浏览器剪贴板权限。'); }
  };
  const pasteText = (text: string) => {
    if (currentStore() !== store || !ready.current || socket.current?.readyState !== WebSocket.OPEN || !terminal.current) { setError('终端尚未连接，内容未发送。'); return false; }
    terminal.current.paste(text); terminal.current.focus(); setError(''); return true;
  };
  const paste = async () => {
    const target = terminal.current;
    if (navigator.clipboard?.readText) {
      try {
        const text = await navigator.clipboard.readText();
        if (currentStore() !== store || target !== terminal.current) return;
        if (pasteText(text)) return;
      } catch { /* HTTP and denied clipboard access use an editable paste field. */ }
    }
    if (currentStore() === store && target === terminal.current) setPasteOpen(true);
  };
  const content = <>
    <div className="mb-2 flex items-center justify-between gap-2"><p role="status" title={status} className="min-w-0 flex-1 truncate text-micro text-muted">{status}</p><div className="flex shrink-0 items-center gap-1"><TerminalAppearanceControl {...appearance} /><Button size="sm" variant="ghost" onMouseDown={event => event.preventDefault()} onClick={() => void copy()}>复制选区</Button><Button size="sm" variant="ghost" onClick={() => void paste()}>粘贴</Button><Button size="sm" variant="ghost" onClick={() => setRetry((value) => value + 1)}>重新连接</Button></div></div>
    {pasteOpen && <div className="absolute inset-x-3 top-10 z-10 space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--background)] p-2 shadow-sm">
      <Textarea autoFocus aria-label="粘贴到终端的内容" placeholder="在这里粘贴内容（⌘V / Ctrl+V）" value={pasteDraft} onChange={event => setPasteDraft(event.target.value)} rows={3} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { setPasteOpen(false); terminal.current?.focus(); } }} />
      <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => { setPasteOpen(false); setPasteDraft(''); terminal.current?.focus(); }}>取消</Button><Button size="sm" disabled={!pasteDraft} onClick={() => { if (pasteText(pasteDraft)) { setPasteOpen(false); setPasteDraft(''); } }}>粘贴到终端</Button></div>
    </div>}
    <div className="relative min-h-32 flex-1">
      <div ref={setBox} aria-label="Workspace 交互终端" data-terminal-theme={appearance.resolved} style={{ background: appearance.theme.background, colorScheme: appearance.resolved }} className="h-full overflow-hidden rounded-[var(--radius-md)] p-2" />
      {error && <p role="alert" className="absolute inset-x-2 bottom-2 max-h-24 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--background)] p-2 text-xs text-[var(--danger)]">{error}</p>}
    </div>
    <div className="mt-2 flex flex-wrap gap-1">{[['Esc','\u001b'],['Tab','\t'],['↑','\u001b[A'],['↓','\u001b[B'],['Ctrl+C','\u0003'],['Enter','\r']].map(([label, key]) => <Button key={label} size="sm" variant="ghost" onClick={() => sendKey(key!)}>{label}</Button>)}</div>
    <p id="workspace-terminal-hint" className="mt-2 text-micro leading-5 text-muted">拖选文字；程序占用鼠标时按住 ⌥（Mac）/ Shift。⌘C / Ctrl+Shift+C 复制，⌘V / Ctrl+Shift+V 粘贴。无选区时 Ctrl+C 中断命令。</p>
  </>;
  if (embedded) return <section aria-label="Agent 终端会话" data-workspace-terminal className="relative flex min-h-0 flex-1 flex-col px-3 py-2">{content}</section>;
  return <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}><DialogContent title={`终端 · ${pane.session} / ${pane.window}`} aria-describedby="workspace-terminal-hint" data-task-detail-portal data-workspace-terminal className="top-[4dvh] z-[90] flex h-[92dvh] w-[min(96vw,1200px)] flex-col overflow-hidden" overlayClassName="z-[80]" onEscapeKeyDown={(event) => event.preventDefault()}>{content}</DialogContent></Dialog>;
}
