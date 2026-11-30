/** Bound SSH bursts without rejecting routine checks from several Agents at once. */
export class SshCommandQueue {
  private active = new Map<string, number>();
  private total = 0;
  private pending: { userId: string; start: () => void }[] = [];
  constructor(private perUser = 4, private global = 32, private perUserWaiting = 32, private globalWaiting = 128) {}

  acquire(userId: string, timeoutMs: number, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new Error('SSH 操作已取消'));
    if (this.pending.length >= this.globalWaiting || this.pending.filter(job => job.userId === userId).length >= this.perUserWaiting)
      return Promise.reject(new Error('SSH 等待队列已满，请稍后重试'));
    return new Promise((resolve, reject) => {
      const remove = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        const index = this.pending.indexOf(job);
        if (index !== -1) this.pending.splice(index, 1);
      };
      const fail = (message: string) => { remove(); reject(new Error(message)); this.drain(); };
      const abort = () => fail('SSH 操作已取消');
      const timer = setTimeout(() => fail('SSH 执行排队超时，请稍后重试'), timeoutMs);
      const job = { userId, start: () => {
        remove();
        this.total++;
        this.active.set(userId, (this.active.get(userId) ?? 0) + 1);
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.total--;
          const left = (this.active.get(userId) ?? 1) - 1;
          if (left) this.active.set(userId, left); else this.active.delete(userId);
          this.drain();
        });
      } };
      this.pending.push(job);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort(); else this.drain();
    });
  }

  private drain() {
    // A saturated account must not block an eligible account behind it.
    while (this.total < this.global) {
      const job = this.pending.find(job => (this.active.get(job.userId) ?? 0) < this.perUser);
      if (!job) return;
      job.start();
    }
  }
}
