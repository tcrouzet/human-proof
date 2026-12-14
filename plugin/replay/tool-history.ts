import { compareTextChanges } from './doomed';
import { spliceSpans, resumeSpans, type Spans } from './text-spans';
import type { RecordingStep } from './recording/types';

function compareResume(step: RecordingStep) {
  const change = step.changes[0];
  const diff = compareTextChanges(change.deletedText, change.insertedText);
  const deletions: number[] = [];
  if (diff) {
    // Map each removal to the surviving text, then past any earlier insertions.
    let removed = 0, added = 0, index = 0;
    for (const { from, to } of diff.deleted) {
      const survivor = from - removed;
      while (index < diff.inserted.length && diff.inserted[index].from - added < survivor) {
        const insert = diff.inserted[index++];
        added += insert.to - insert.from;
      }
      const position = survivor + added;
      if (diff.inserted[index]?.from !== position) deletions.push(position);
      removed += to - from;
    }
  }
  return { diff, deletions };
}

export class ToolHistory {
  private sequence = 0;
  private spans: Spans = [];
  resumed: Spans = [];
  private readonly snapshots = [{ tools: this.spans, resumed: this.resumed }];
  private readonly comparisons = new WeakMap<RecordingStep, ReturnType<typeof compareResume>>();

  constructor(private readonly steps: readonly RecordingStep[], readonly toolSteps: ReadonlySet<number>) {}

  resume(step: RecordingStep) {
    let result = this.comparisons.get(step);
    if (!result) {
      result = compareResume(step);
      this.comparisons.set(step, result);
    }
    return result;
  }

  at(sequence: number): Spans {
    const blockSize = 256;
    const block = Math.min(Math.floor(sequence / blockSize), this.snapshots.length - 1);
    if (this.sequence > sequence || this.sequence < block * blockSize) {
      this.sequence = block * blockSize;
      this.spans = this.snapshots[block].tools;
      this.resumed = this.snapshots[block].resumed;
    }
    while (this.sequence < sequence) {
      const step = this.steps[this.sequence++];
      if (step.kind === 'resume') {
        const { deletedText, insertedText } = step.changes[0];
        const { diff } = this.resume(step);
        if (this.spans.length) this.spans = resumeSpans(this.spans, deletedText, insertedText, false, diff);
        this.resumed = resumeSpans(this.resumed, deletedText, insertedText, true, diff);
      } else {
        const tool = this.toolSteps.has(this.sequence);
        for (let i = step.changes.length - 1; i >= 0; i--) {
          const change = step.changes[i];
          if (change.automaticQuote && change.deletedText.length === 1) {
            const space = change.fromBefore + (change.insertedText.startsWith('«') ? 1 : 0);
            if (change.insertedText.length > 1) {
              this.spans = spliceSpans(this.spans, space, space, 1, false);
              this.resumed = spliceSpans(this.resumed, space, space, 1, false);
            }
            continue;
          }
          this.spans = spliceSpans(this.spans, change.fromBefore, change.toBefore, change.insertedText.length, tool && !change.automaticQuote && !change.automaticSpacing);
          this.resumed = spliceSpans(this.resumed, change.fromBefore, change.toBefore, change.insertedText.length, false);
        }
      }
      if (this.sequence % blockSize === 0) this.snapshots[this.sequence / blockSize] = { tools: this.spans, resumed: this.resumed };
    }
    return this.spans;
  }
}
