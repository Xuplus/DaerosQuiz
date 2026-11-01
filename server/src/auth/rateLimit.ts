/**
 * In-memory fixed-window rate limiter. One process serves the whole game, so
 * no shared store is needed. Keys are free-form, e.g. `login:ip:1.2.3.4`.
 */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Count a hit; returns false once the key is over its limit for this window. */
  take(key: string): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    h.count++;
    return h.count <= this.limit;
  }

  /** Is the key over its limit right now (without counting a hit)? */
  isLimited(key: string): boolean {
    const h = this.hits.get(key);
    return !!h && h.resetAt > Date.now() && h.count >= this.limit;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  /** Drop expired windows so the map can't grow without bound. */
  sweep(): void {
    const now = Date.now();
    for (const [k, h] of this.hits) if (h.resetAt <= now) this.hits.delete(k);
  }
}
