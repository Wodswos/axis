import { afterEach, expect, it, vi } from 'vitest';
import { SshCommandQueue } from '../src/sshConcurrency';

afterEach(() => vi.useRealTimers());

it('queues a burst from one account and admits other accounts without exceeding limits', async () => {
  const queue = new SshCommandQueue(2, 3), started: string[] = [];
  const a = await queue.acquire('alice', 1000), b = await queue.acquire('alice', 1000);
  const waiting = queue.acquire('alice', 1000).then(release => { started.push('alice'); return release; });
  const c = await queue.acquire('bob', 1000);
  expect(started).toEqual([]);
  c(); await Promise.resolve(); expect(started).toEqual([]);
  a(); const d = await waiting; expect(started).toEqual(['alice']);
  a(); // A repeated release must not create an extra execution slot.
  let extra = false;
  const next = queue.acquire('alice', 1000).then(release => { extra = true; return release; });
  await Promise.resolve(); expect(extra).toBe(false);
  b(); (await next)(); d();
});

it('bounds waiting work and preserves FIFO per account without head-of-line blocking', async () => {
  const queue = new SshCommandQueue(1, 2, 2, 3), started: string[] = [];
  const a = await queue.acquire('alice', 1000), b = await queue.acquire('bob', 1000);
  const enqueue = (user: string, label: string) => queue.acquire(user, 1000).then(release => { started.push(label); return release; });
  const a1 = enqueue('alice', 'a1'), a2 = enqueue('alice', 'a2');
  await expect(queue.acquire('alice', 1000)).rejects.toThrow('队列已满');
  const b1 = enqueue('bob', 'b1');
  await expect(queue.acquire('charlie', 1000)).rejects.toThrow('队列已满');
  b(); (await b1)(); expect(started).toEqual(['b1']);
  a(); (await a1)(); (await a2)(); expect(started).toEqual(['b1', 'a1', 'a2']);
});

it('removes cancelled and expired requests without ever running them or leaking capacity', async () => {
  vi.useFakeTimers();
  const queue = new SshCommandQueue(1, 1, 1, 1), release = await queue.acquire('alice', 1000);
  const abort = new AbortController();
  const cancelled = expect(queue.acquire('alice', 1000, abort.signal)).rejects.toThrow('已取消');
  abort.abort(); await cancelled;
  await expect(queue.acquire('alice', 1000, abort.signal)).rejects.toThrow('已取消');
  const expired = expect(queue.acquire('alice', 30)).rejects.toThrow('排队超时');
  await vi.advanceTimersByTimeAsync(30); await expired;
  release(); (await queue.acquire('alice', 1000))();
  expect(vi.getTimerCount()).toBe(0);
});
