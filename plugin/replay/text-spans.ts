import { compareTextChanges } from './doomed';

type Span = { readonly from: number; readonly to: number };
export type Spans = readonly Span[];

export function spliceSpans(spans: Spans, from: number, to: number, length: number, markInserted: boolean): Spans {
  const mark = markInserted && length > 0;
  if (!mark && (!spans.length || from >= spans[spans.length - 1].to)) return spans;
  const result: Span[] = [];
  const append = (start: number, end: number) => {
    if (start >= end) return;
    const previous = result[result.length - 1];
    if (previous?.to === start) result[result.length - 1] = { from: previous.from, to: end };
    else result.push({ from: start, to: end });
  };
  let index = 0;
  while (index < spans.length && spans[index].to <= from) result.push(spans[index++]);
  if (index < spans.length) append(spans[index].from, Math.min(from, spans[index].to));
  if (mark) append(from, from + length);
  const offset = from + length - to;
  for (; index < spans.length; index++) append(Math.max(to, spans[index].from) + offset, spans[index].to + offset);
  return result;
}

export function resumeSpans(spans: Spans, before: string, after: string, markInserted: boolean): Spans {
  const diff = compareTextChanges(before, after);
  if (diff) {
    for (let i = diff.deleted.length - 1; i >= 0; i--) {
      const { from, to } = diff.deleted[i];
      spans = spliceSpans(spans, from, to, 0, false);
    }
    for (const { from, to } of diff.inserted) spans = spliceSpans(spans, from, from, to - from, markInserted);
    return spans;
  }
  let prefix = 0, suffix = 0;
  const common = Math.min(before.length, after.length);
  while (prefix < common && before[prefix] === after[prefix]) prefix++;
  while (suffix < common - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  return spliceSpans(spans, prefix, before.length - suffix, after.length - prefix - suffix, false);
}
