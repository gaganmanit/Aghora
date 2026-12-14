/**
 * Counts login attempts per key in a sliding window, in memory (one API process in R1).
 * An attempt is reserved synchronously before any async work, so parallel requests cannot
 * all slip past the check. A successful login releases its slot.
 */
export class LoginRateLimiter {
  private readonly attempts = new Map<string, number[]>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const kept = (this.attempts.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length > 0) this.attempts.set(key, kept);
    else this.attempts.delete(key);
    return kept;
  }

  /** Reserves an attempt for the key. Returns false, recording nothing, when the key is at its cap. */
  tryReserve(key: string): boolean {
    if (this.attempts.size > 10_000) {
      for (const k of [...this.attempts.keys()]) this.recent(k);
    }
    const kept = this.recent(key);
    if (kept.length >= this.max) return false;
    this.attempts.set(key, [...kept, this.now()]);
    return true;
  }

  /** Gives back the most recent reservation (after a successful login). */
  release(key: string): void {
    const kept = this.recent(key);
    kept.pop();
    if (kept.length > 0) this.attempts.set(key, kept);
    else this.attempts.delete(key);
  }
}
