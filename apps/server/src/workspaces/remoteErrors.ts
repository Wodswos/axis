/** Transport failures are safe to retry for read-only checks, never for input delivery. */
export function transientRemoteError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /kex_exchange_identification|connection reset|connection (?:timed out|closed)|broken pipe|network is unreachable|no route to host|econnreset|etimedout|SSH 请求超时|SSH 请求过多|SSH 执行排队超时|SSH 等待队列已满/i.test(message);
}
