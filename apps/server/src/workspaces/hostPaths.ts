import { shellQuote as q } from '../connections';

export function validateHostPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || /[\0\r\n]/.test(value) || (value && !value.startsWith('/') && value !== '~' && !value.startsWith('~/')))
    throw new Error('路径需要以 / 或 ~/ 开头');
  return value;
}
const encode = `base64 | tr -d '\\n'`;
const expand = (path: string) => [`query=${q(path)}`, 'case "$query" in "~") query="$HOME/" ;; "~/"*) query="$HOME${query#\\~}" ;; "") query="$HOME/" ;; esac'];

/** Only paths/refs are returned; no shell expansion, file contents, or Git hooks. */
export function hostPathsScript(path: string): string {
  validateHostPath(path);
  return ['set -eu', ...expand(path),
    'base=${query%/*}; prefix=${query##*/}; [ -n "$base" ] || base=/',
    '[ -d "$base" ] && [ -r "$base" ] || { echo "目录不存在或当前 SSH 用户无权读取" >&2; exit 1; }',
    'base=$(cd -- "$base" && pwd -P)',
    `printf 'BASE\\t'; printf '%s' "$base" | ${encode}; printf '\\n'`,
    'count=0',
    'for entry in "$base"/.[!.]* "$base"/..?* "$base"/*; do',
    '  [ -d "$entry" ] || continue; name=${entry##*/}',
    '  [ "$name" != .git ] || continue; case "$name" in "$prefix"*) ;; *) continue ;; esac',
    '  if [ "$count" -ge 100 ]; then printf "MORE\\n"; break; fi; count=$((count+1))',
    '  kind=directory; if [ -e "$entry/.git" ] || { [ -f "$entry/HEAD" ] && [ -d "$entry/objects" ]; }; then kind=repository; fi',
    `  printf '%s\\t' "$kind"; printf '%s' "$entry" | ${encode}; printf '\\n'`,
    'done',
  ].join('\n');
}
export function parseHostPaths(output: string) {
  const lines = output.trim().split('\n');
  const directory = Buffer.from(lines[0]?.split('\t')[1] ?? '', 'base64').toString('utf8');
  if (!lines[0]?.startsWith('BASE\t') || !directory.startsWith('/')) throw new Error('远端目录提示无效');
  const entries = lines.slice(1).filter(line => /^(directory|repository)\t/.test(line)).map(line => {
    const [kind, encoded] = line.split('\t'), path = Buffer.from(encoded!, 'base64').toString('utf8').replace(/^\/\//, '/');
    return { path, name: path.slice(path.lastIndexOf('/') + 1), repository: kind === 'repository' };
  }).filter(entry => !/[\0\r\n]/.test(entry.path)).slice(0,100);
  return { directory, entries, truncated: lines.includes('MORE') };
}
export function hostRepositoryScript(path: string): string {
  validateHostPath(path);
  return ['set -eu', ...expand(path),
    'command -v git >/dev/null || { echo "执行主机尚未安装 Git" >&2; exit 1; }',
    'git_read() { git -c core.fsmonitor=false -c core.hooksPath=/dev/null -C "$query" "$@"; }',
    'if ! git_read rev-parse --git-common-dir >/dev/null 2>&1; then printf "INVALID\\n"; exit 0; fi',
    'printf "VALID\\n"',
    `branch=$(git_read symbolic-ref --short HEAD 2>/dev/null || true); printf 'BRANCH\\t'; printf '%s' "$branch" | ${encode}; printf '\\n'`,
    `git_read for-each-ref --count=100 --format='%(refname:short)' refs/heads refs/remotes/origin | while IFS= read -r ref; do printf 'REF\\t'; printf '%s' "$ref" | ${encode}; printf '\\n'; done`,
  ].join('\n');
}
export function parseHostRepository(output: string) {
  const lines = output.trim().split('\n');
  if (!['VALID','INVALID'].includes(lines[0]!)) throw new Error('远端 Git 检查结果无效');
  const values = (prefix: string) => lines.filter(line => line.startsWith(prefix+'\t')).map(line => Buffer.from(line.slice(prefix.length+1),'base64').toString('utf8'));
  return { valid: lines[0] === 'VALID', branch: values('BRANCH')[0] || null, refs: [...new Set(values('REF').map(ref => ref.replace(/^origin\//,'')))].filter(ref => ref !== 'HEAD') };
}
