import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { currentStore, useNexus } from '@nexus/crdt';
import { agentWorkspaceApi, type HostRepository } from './agentWorkspaceApi';

export function RemotePathInput({ serverId, value, onChange, label, className, placeholder, repository = false, onRepository, autoFocus }: {
  serverId: string; value: string; onChange: (value: string) => void; label: string;
  className?: string; placeholder?: string; repository?: boolean; autoFocus?: boolean;
  onRepository?: (value?: HostRepository) => void;
}) {
  const store = useNexus(), id = useId(), root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [composing, setComposing] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof agentWorkspaceApi.hostPaths>>>();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [index, setIndex] = useState(-1);
  const [above, setAbove] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => { const bounds = root.current?.getBoundingClientRect(); if (bounds) setAbove(window.innerHeight - bounds.bottom < 240 && bounds.top > 240); };
    position(); window.addEventListener('resize', position); window.addEventListener('scroll', position, true);
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [open]);
  const [repo, setRepo] = useState<HostRepository>();
  const notify = useRef(onRepository); notify.current = onRepository;
  useEffect(() => {
    setResult(undefined); setIndex(-1); setError(''); setBusy(false);
    if (!open || composing || !serverId) return;
    let stale = false;
    const timer = setTimeout(() => {
      setBusy(true);
      void agentWorkspaceApi.hostPaths(serverId, value).then(data => {
        if (!stale && currentStore() === store) setResult(data);
      }).catch(e => { if (!stale && currentStore() === store) setError(e.message); })
        .finally(() => { if (!stale) setBusy(false); });
    }, 350);
    return () => { stale = true; clearTimeout(timer); };
  }, [serverId, value, open, composing, store]);
  useEffect(() => {
    setRepo(undefined); notify.current?.(undefined);
    if (!serverId || !repository || !value || composing) return;
    let stale = false;
    const timer = setTimeout(() => {
      void agentWorkspaceApi.hostRepository(serverId, value).then(data => {
        if (!stale && currentStore() === store) { setRepo(data); notify.current?.(data); }
      }).catch(() => { /* Optional hints never prevent manual configuration. */ });
    }, 650);
    return () => { stale = true; clearTimeout(timer); };
  }, [serverId, value, repository, composing, store]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  const choose = (entry: NonNullable<typeof result>['entries'][number]) => {
    onChange(entry.path + (repository && entry.repository ? '' : '/'));
    setIndex(-1);
    if (repository && entry.repository) setOpen(false);
  };
  return <div ref={root} className="relative min-w-0 flex-1">
    <input data-remote-path-open={open && !!serverId ? 'true' : undefined} aria-label={label} role="combobox" aria-autocomplete="list" aria-expanded={open && !!serverId} aria-controls={id}
      aria-activedescendant={index >= 0 ? `${id}-${index}` : undefined} autoFocus={autoFocus} autoComplete="off"
      value={value} className={className} placeholder={placeholder ?? '/ 或 ~/ · 输入路径以查看远端目录'}
      onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={event => { if (!root.current?.contains(event.relatedTarget as Node)) setOpen(false); }}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      onChange={event => { onChange(event.target.value); setOpen(true); }}
      onKeyDown={event => {
        if (composing || event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); }
        if (!open || !result?.entries.length) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); setIndex(previous => (previous + (event.key === 'ArrowDown' ? 1 : -1) + result.entries.length) % result.entries.length);
        } else if (event.key === 'Enter' && index >= 0) { event.preventDefault(); choose(result.entries[index]!); }
      }} />
    {open && serverId && <div id={id} role="listbox" aria-label="远端路径建议" className={`absolute inset-x-0 z-50 max-h-52 overflow-y-auto rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1 shadow-[var(--shadow-md)] ${above ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
      {busy || (!result && !error) ? <p className="px-2 py-2 text-xs text-muted">读取远端目录…</p> : error ? <p className="px-2 py-2 text-xs text-muted">{error}；可继续手动填写。</p> : <>
        {result && <p className="break-all px-2 py-1 text-micro text-muted">{result.directory}</p>}
        {result?.entries.map((entry, i) => <button key={entry.path} id={`${id}-${i}`} type="button" role="option" aria-selected={index === i}
          onMouseDown={event => event.preventDefault()} onMouseEnter={() => setIndex(i)} onClick={() => choose(entry)}
          className={`flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] ${index === i ? 'bg-[var(--accent-surface)] text-[var(--accent-primary)]' : ''}`}>
          <span className="truncate">{entry.name}/</span>{entry.repository && <span className="shrink-0 text-micro text-muted">Git 仓库</span>}
        </button>)}
        {result && !result.entries.length && <p className="px-2 py-2 text-xs text-muted">没有匹配目录，可继续手动填写</p>}
        {result?.truncated && <p className="px-2 py-1 text-micro text-muted">仅显示前 100 项，请继续输入路径</p>}
      </>}
    </div>}
    {repo && <p role="status" className={`mt-1 text-micro ${repo.valid ? 'text-muted' : 'text-[var(--status-danger)]'}`}>
      {repo.valid ? `Git 仓库${repo.branch ? ` · 当前分支 ${repo.branch}` : ''}` : '此主机上未找到有效 Git 仓库'}
    </p>}
  </div>;
}
