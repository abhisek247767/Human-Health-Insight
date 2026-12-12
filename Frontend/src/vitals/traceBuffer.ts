export type Sample = { t: number; v: number }; // t = browser clock (performance.now() ms)

/**
 * Rolling buffer of waveform samples from SmartSpectra (breath or pulse trace).
 *
 * The SDK stamps samples with its own clock and they arrive in batches with some delay.
 * We map them onto the browser clock with the smallest offset seen (the least-delayed batch),
 * and keep a smoothed "display delay" so waveforms can scroll smoothly instead of jumping per batch.
 */
export class TraceBuffer {
  samples: Sample[] = [];
  private offset: number | null = null;
  private lastArrival: number | null = null;
  private delay = 0; // smoothed ms between "now" and the newest sample we can safely draw
  private readonly keepMs: number;

  constructor(keepMs = 90_000) {
    this.keepMs = keepMs;
  }

  /** raw = [[sensor time ms, value], ...] in time order */
  push(raw: [number, number][], arrival = performance.now()) {
    if (!raw.length) return;
    const newestSensor = raw[raw.length - 1][0];
    const offset = arrival - newestSensor;
    if (this.offset === null || offset < this.offset) this.offset = offset;

    for (const [t, v] of raw) {
      const ct = t + this.offset;
      const last = this.samples[this.samples.length - 1];
      if (last && ct <= last.t) continue;
      this.samples.push({ t: ct, v });
    }

    // Delay = how far behind the newest sample is + the gap until the next batch normally arrives
    const gap = this.lastArrival === null ? 0 : Math.min(3000, arrival - this.lastArrival);
    this.lastArrival = arrival;
    const target = arrival - (newestSensor + this.offset) + gap;
    this.delay = this.delay === 0 ? target : this.delay * 0.8 + target * 0.2;

    const cutoff = arrival - this.keepMs;
    let drop = 0;
    while (drop < this.samples.length && this.samples[drop].t < cutoff) drop++;
    if (drop) this.samples.splice(0, drop);
  }

  clear() {
    this.samples = [];
    this.offset = null;
    this.lastArrival = null;
    this.delay = 0;
  }

  get lastTime(): number | null {
    return this.samples.length ? this.samples[this.samples.length - 1].t : null;
  }

  /** The time a live display should treat as "now" (slightly behind real time). */
  displayEdge(now = performance.now()): number {
    return now - this.delay;
  }

  /** Samples with from <= t <= to (binary search on the start). */
  range(from: number, to: number): Sample[] {
    const s = this.samples;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid].t < from) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < s.length && s[end].t <= to) end++;
    return s.slice(lo, end);
  }

  /** Linear interpolation at time t, or null outside the data. */
  valueAt(t: number): number | null {
    const s = this.samples;
    if (!s.length || t < s[0].t || t > s[s.length - 1].t) return null;
    let lo = 0;
    let hi = s.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (s[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = s[lo];
    const b = s[hi];
    if (b.t === a.t) return a.v;
    return a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
  }
}
