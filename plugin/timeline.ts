export interface TimelinePoint {
  elapsed: number;
  time: number;
  sequence: number;
  characters: number;
  typingSince?: number;
}

export interface TimelineWindow {
  first: TimelinePoint;
  low: TimelinePoint;
  high: TimelinePoint;
  last: TimelinePoint;
  firstTimed?: TimelinePoint;
  lastTimed?: TimelinePoint;
  typingMs: number;
  typed: number;
  cutAt?: number;
}

export function typingSpeedLevel(wordsPerMinute: number) {
  if (wordsPerMinute < 25) return 'typingLevelBeginner';
  if (wordsPerMinute < 40) return 'typingLevelBelowAverage';
  if (wordsPerMinute < 60) return 'typingLevelAverage';
  if (wordsPerMinute < 80) return 'typingLevelAboveAverage';
  if (wordsPerMinute < 100) return 'typingLevelFast';
  return 'typingLevelExpert';
}

export function timelineRates(windows: readonly TimelineWindow[]) {
  const groups: { end: number; typed: number; duration: number }[] = [];
  let typed = 0, duration = 0;
  for (const [index, window] of windows.entries()) {
    typed += window.typed;
    duration += window.typingMs;
    if (duration < 2000) continue;
    groups.push({ end: index, typed, duration });
    typed = duration = 0;
  }
  const last = groups[groups.length - 1];
  if (last && duration > 0) {
    last.end = windows.length - 1;
    last.typed += typed;
    last.duration += duration;
  }
  const rates: (number | null)[] = windows.map(() => null);
  const samples: number[] = [];
  let index = 0;
  for (const group of groups) {
    const rate = group.typed * 60_000 / group.duration;
    samples.push(rate);
    for (; index <= group.end; index++) {
      if (windows[index].typingMs > 0) rates[index] = rate;
    }
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const median = count ? (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2 : null;
  return { rates, samples, median };
}

export class WritingTimeline {
  readonly windows: TimelineWindow[] = [];
  private elapsed = 0;
  private interval = 3000;
  private cutAt?: number;
  private typingSince?: number;

  advance(delay: number, compress: boolean): void {
    this.elapsed += compress ? Math.min(delay, 1000) : delay;
    if (compress) this.cutAt = this.elapsed;
  }

  add(time: number, sequence: number, characters: number, typed = 0, typingMs = 0): void {
    if (typingMs > 0) this.typingSince ??= this.elapsed - typingMs;
    else this.typingSince = undefined;
    const point = { elapsed: this.elapsed, time, sequence, characters, typingSince: this.typingSince };
    const timed = typingMs > 0 ? point : undefined;
    const current = this.windows[this.windows.length - 1];
    if (current && this.cutAt === undefined && point.elapsed - current.first.elapsed < this.interval) {
      current.last = point;
      if (timed) {
        current.firstTimed ??= timed;
        current.lastTimed = timed;
      }
      if (characters < current.low.characters) current.low = point;
      if (characters > current.high.characters) current.high = point;
      current.typed += typed;
      current.typingMs += typingMs;
      return;
    }
    this.windows.push({ first: point, low: point, high: point, last: point, firstTimed: timed, lastTimed: timed, typed, typingMs, cutAt: this.cutAt });
    this.cutAt = undefined;
    if (this.windows.length > 1024) this.compact();
  }

  private compact(): void {
    this.interval *= 2;
    for (let read = 0; read + 1 < this.windows.length; read += 2) {
      const left = this.windows[read], right = this.windows[read + 1];
      this.windows[read / 2] = { first: left.first, last: right.last, low: left.low.characters <= right.low.characters ? left.low : right.low,
        firstTimed: left.firstTimed ?? right.firstTimed, lastTimed: right.lastTimed ?? left.lastTimed,
        high: left.high.characters >= right.high.characters ? left.high : right.high,
        typed: left.typed + right.typed, typingMs: left.typingMs + right.typingMs, cutAt: right.cutAt ?? left.cutAt };
    }
    const last = this.windows.length - 1;
    this.windows[last / 2] = this.windows[last];
    this.windows.length = last / 2 + 1;
  }
}
