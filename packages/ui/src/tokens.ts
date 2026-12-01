/** Numeric geometry needed by canvas measurement. Keep aligned with tokens.css. */
export const UI_GEOMETRY = {
  nodeTitleSize: 14,
  nodeTitleWeight: 600,
  nodeTitleLeading: 20,
  rootInsetX: 16,
  rootInsetY: 12,
  nodeInsetX: 14,
  nodeInsetY: 10,
  gridGap: 20,
  gridDotSize: 1,
  edgeWidth: 1.5,
  edgeActiveWidth: 2,
  priorityBadgeSpace: 32,
  agentBadgeHeight: 20,
  agentBadgeGap: 6,
  agentBadgeMinWidth: 96,
} as const;

/** Non-CSS APIs (xterm, native color inputs) need resolved semantic colors. */
export function tokenValue(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function terminalTheme(mode = document.documentElement.classList.contains('dark') ? 'dark' : 'light') {
  const color = (name: string) => tokenValue(`--terminal-${mode}-${name}`);
  return {
    background: color('bg'),
    foreground: color('text'),
    cursor: color('cursor'),
    cursorAccent: color('bg'),
    selectionBackground: color('selection'),
    selectionInactiveBackground: color('selection'),
    black: color('black'), red: color('red'), green: color('green'), yellow: color('yellow'),
    blue: color('blue'), magenta: color('magenta'), cyan: color('cyan'), white: color('white'),
    brightBlack: color('bright-black'), brightWhite: color('bright-white'),
    brightRed: color('red'), brightGreen: color('green'), brightYellow: color('yellow'),
    brightBlue: color('blue'), brightMagenta: color('magenta'), brightCyan: color('cyan'),
  };
}
