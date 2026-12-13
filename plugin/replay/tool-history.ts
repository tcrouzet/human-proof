import { spliceSpans, resumeSpans, type Spans } from './text-spans';
import type { RecordingStep } from './recording/types';

export class ToolHistory {
  private sequence = 0;
  private spans: Spans = [];
  private readonly snapshots: Spans[] = [this.spans];

  constructor(private readonly steps: readonly RecordingStep[], readonly toolSteps: ReadonlySet<number>) {}

  at(sequence: number): Spans {
    if (!this.toolSteps.size) return this.spans;
    const blockSize = 256;
    const block = Math.min(Math.floor(sequence / blockSize), this.snapshots.length - 1);
    if (this.sequence > sequence || this.sequence < block * blockSize) {
      this.sequence = block * blockSize;
      this.spans = this.snapshots[block];
    }
    while (this.sequence < sequence) {
      const step = this.steps[this.sequence++];
      if (step.kind === 'resume') {
        const change = step.changes[0];
        if (this.spans.length) this.spans = resumeSpans(this.spans, change.deletedText, change.insertedText, false);
      } else {
        const tool = this.toolSteps.has(this.sequence);
        for (let i = step.changes.length - 1; i >= 0; i--) {
          const change = step.changes[i];
          if (change.automaticQuote && change.deletedText.length === 1) {
            const space = change.fromBefore + (change.insertedText.startsWith('«') ? 1 : 0);
            if (change.insertedText.length > 1) this.spans = spliceSpans(this.spans, space, space, 1, false);
            continue;
          }
          this.spans = spliceSpans(this.spans, change.fromBefore, change.toBefore, change.insertedText.length, tool && !change.automaticQuote);
        }
      }
      if (this.sequence % blockSize === 0) this.snapshots[this.sequence / blockSize] = this.spans;
    }
    return this.spans;
  }
}
