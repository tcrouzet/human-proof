export interface DistributionSummary {
  count: number;
  median: number;
  p10: number;
  p25: number;
  p75: number;
  p90: number;
  iqr: number;
  mad: number;
}

export class Distribution {
  private counts: Map<number, number> | undefined = new Map();
  private count = 0;

  add(value: number): void {
    if (!this.counts) return;
    const count = this.counts.get(value) ?? 0;
    if (!count && this.counts.size >= 65_536) { this.counts = undefined; return; }
    this.counts.set(value, count + 1);
    this.count++;
  }

  summary(): DistributionSummary | null {
    if (!this.counts || !this.count) return null;
    const ordered = [...this.counts].sort((a, b) => a[0] - b[0]);
    const quantile = (entries: [number, number][], fraction: number) => {
      const rank = (this.count - 1) * fraction, lower = Math.floor(rank), upper = Math.ceil(rank);
      let cumulative = 0, low = entries[0][0];
      for (const [value, count] of entries) {
        if (cumulative <= lower && lower < cumulative + count) low = value;
        cumulative += count;
        if (upper < cumulative) return low + (value - low) * (rank - lower);
      }
      return low;
    };
    const median = quantile(ordered, 0.5), p25 = quantile(ordered, 0.25), p75 = quantile(ordered, 0.75);
    const deviations = new Map<number, number>();
    for (const [value, count] of ordered) {
      const deviation = Math.abs(value - median);
      deviations.set(deviation, (deviations.get(deviation) ?? 0) + count);
    }
    return { count: this.count, median, p10: quantile(ordered, 0.1), p25, p75, p90: quantile(ordered, 0.9), iqr: p75 - p25,
      mad: quantile([...deviations].sort((a, b) => a[0] - b[0]), 0.5) };
  }
}
