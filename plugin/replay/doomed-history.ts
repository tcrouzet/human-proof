import { resumeSpans, spliceSpans, type Spans } from './text-spans';
import type { RecordingStep } from './recording/types';

const blockSize = 64;

export class DoomedHistory {
  private readonly stride: number;
  private readonly checkpoints = new Map<number, Spans>();
  private blockStart = -1;
  private block: Spans[] = [];

  constructor(private readonly steps: readonly RecordingStep[]) {
    this.stride = blockSize * Math.max(1, Math.ceil(steps.length / (128 * blockSize)));
    this.checkpoints.set(steps.length, []);
  }

  at(sequence: number): Spans {
    const start = sequence - sequence % blockSize;
    if (start !== this.blockStart) {
      const end = Math.min(start + blockSize - 1, this.steps.length);
      let cursor = Math.min(this.steps.length, Math.ceil(end / this.stride) * this.stride);
      while (!this.checkpoints.has(cursor)) cursor = Math.min(this.steps.length, cursor + this.stride);
      let spans = this.checkpoints.get(cursor)!;
      this.block = [];
      while (true) {
        if (cursor <= end) this.block[cursor - start] = spans;
        if (cursor === start) break;
        const step = this.steps[--cursor];
        if (step.kind === 'resume') {
          const change = step.changes[0];
          spans = resumeSpans(spans, change.insertedText, change.deletedText, true);
        } else {
          // Undo each splice: the restored characters are exactly those this edit removed.
          for (let i = step.changes.length - 1; i >= 0; i--) {
            const change = step.changes[i];
            if (change.automaticQuote && change.deletedText.length === 1) {
              const space = change.fromAfter + (change.insertedText.startsWith('«') ? 1 : 0);
              if (change.insertedText.length > 1) spans = spliceSpans(spans, space, space + 1, 0, false);
              continue;
            }
            spans = spliceSpans(spans, change.fromAfter, change.toAfter, change.deletedText.length, true);
          }
        }
        if (cursor % this.stride === 0) this.checkpoints.set(cursor, spans);
      }
      this.blockStart = start;
    }
    return this.block[sequence - start];
  }
}
