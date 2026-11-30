import React, { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useNexus } from '@nexus/crdt';
import { SelectField, terminalTheme } from '@nexus/ui';

type TerminalAppearance = 'auto' | 'light' | 'dark';
const preferenceEvent = 'nexus-terminal-appearance';
const memoryPreferences = new Map<string, TerminalAppearance>();
const subscribeTheme = (notify: () => void) => {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
};
const interfaceIsDark = () => document.documentElement.classList.contains('dark');

/** Appearance only: switching themes never reconnects the terminal or sends remote input. */
export function useTerminalAppearance() {
  const store = useNexus(), key = `nexus-terminal-appearance:${store.userId}`;
  const read = useCallback((): TerminalAppearance => {
    if (memoryPreferences.has(key)) return memoryPreferences.get(key)!;
    try { const value = localStorage.getItem(key); return value === 'light' || value === 'dark' ? value : 'auto'; }
    catch { return 'auto'; }
  }, [key]);
  const subscribe = useCallback((notify: () => void) => {
    const storage = (event: StorageEvent) => { if (!event.key || event.key === key) { memoryPreferences.delete(key); notify(); } };
    window.addEventListener(preferenceEvent, notify); window.addEventListener('storage', storage);
    return () => { window.removeEventListener(preferenceEvent, notify); window.removeEventListener('storage', storage); };
  }, [key]);
  const mode = useSyncExternalStore(subscribe, read);
  const dark = useSyncExternalStore(subscribeTheme, interfaceIsDark);
  const resolved = mode === 'auto' ? (dark ? 'dark' : 'light') : mode;
  const theme = useMemo(() => terminalTheme(resolved), [resolved]);
  const setMode = (next: string) => {
    if (next !== 'auto' && next !== 'light' && next !== 'dark') return;
    try { localStorage.setItem(key, next); memoryPreferences.delete(key); }
    catch { memoryPreferences.set(key, next); }
    window.dispatchEvent(new Event(preferenceEvent));
  };
  return { mode, resolved, theme, setMode };
}

export function TerminalAppearanceControl({ mode, setMode }: Pick<ReturnType<typeof useTerminalAppearance>, 'mode' | 'setMode'>) {
  return <SelectField aria-label="终端主题" title="终端主题" value={mode} onValueChange={setMode} triggerLabel="主题" className="h-7 w-20 border-transparent bg-transparent px-2" contentClassName="z-[110]" options={[
    { value: 'auto', label: '跟随界面' }, { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' },
  ]} />;
}
