import type { Text } from '@codemirror/state';
import { reconstructJournal, type Change, type JournalRow } from './journal';

interface Range { from: number; to: number }

export function characters(text: string): number {
  let count = 0;
  const points = text[Symbol.iterator]();
  while (!points.next().done) count++;
  return count;
}

function addressRanges(text: string, offset: number): Range[] {
  const ranges: Range[] = [];
  // Unprefixed domains and filenames can look alike in Markdown.
  const start = /(?:^|[^\p{L}\p{N}_@.-])([a-z][a-z\d+.-]{0,31}:\/\/(?=[^\s<>])|mailto:(?=[^\s<>])|www\.(?=[\p{L}\d])|(?:[\p{L}\d](?:[\p{L}\d-]{0,61}[\p{L}\d])?\.)+(?:xn--[a-z0-9-]+|[\p{L}]{2,63})(?![\p{L}\d_-]))/giu;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const prefix = match[1], from = start.lastIndex - prefix.length;
    if (/\.(?:md|txt|pdf|docx?|png|jpe?g|svg|json|css|[jt]s|html?|zip)$/i.test(prefix) &&
        !/^[/?#:]/.test(text.slice(start.lastIndex, start.lastIndex + 1)) && !/^www\./i.test(prefix)) continue;
    let end = start.lastIndex, parens = 0, brackets = 0;
    while (end < text.length) {
      const c = text[end];
      if (/[\s<>"`«»“”‘’]/u.test(c)) break;
      if (c === '(') parens++;
      if (c === ')') { if (!parens) break; parens--; }
      if (c === '[') brackets++;
      if (c === ']') { if (!brackets) break; brackets--; }
      end++;
    }
    start.lastIndex = end;
    while (end > from && /[.,;:!?…']/.test(text[end - 1])) end--;
    if (end > from) ranges.push({ from: offset + from, to: offset + end });
  }
  return ranges;
}

// A changed word can join or split an address. Only its whitespace-delimited surroundings need rescanning.
function tokenEdge(doc: Text, pos: number, direction: -1 | 1): number {
  while (direction < 0 ? pos > 0 : pos < doc.length) {
    const start = direction < 0 ? Math.max(0, pos - 128) : pos;
    const end = direction < 0 ? pos : Math.min(doc.length, pos + 128);
    const chunk = doc.sliceString(start, end);
    if (direction < 0) {
      for (let i = chunk.length - 1; i >= 0; i--) if (/\s/u.test(chunk[i])) return start + i + 1;
    } else {
      const space = chunk.search(/\s/u);
      if (space >= 0) return start + space;
    }
    pos = direction < 0 ? start : end;
  }
  return pos;
}

export class AddressMask {
  private ranges: Range[] = [];
  hiddenCharacters = 0;

  constructor(doc: Text, edits: Range[]) {
    for (let i = 0; i < edits.length; i++) {
      const { from, to } = edits[i];
      const start = tokenEdge(doc, from, -1);
      let end = tokenEdge(doc, to, 1);
      while (i + 1 < edits.length && edits[i + 1].from <= end) {
        const next = edits[++i];
        if (next.to > end) end = tokenEdge(doc, next.to, 1);
      }
      const text = doc.sliceString(start, end);
      for (const range of addressRanges(text, start)) {
        this.ranges.push(range);
        this.hiddenCharacters += characters(text.slice(range.from - start, range.to - start));
      }
    }
  }

  private firstEndingAfter(pos: number): number {
    let lo = 0, hi = this.ranges.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.ranges[mid].to <= pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  includes(pos: number): boolean {
    const range = this.ranges[this.firstEndingAfter(pos)];
    return !!range && range.from <= pos;
  }

  outside(from: number, text: string): string {
    const end = from + text.length;
    let last = from, result = '';
    for (let i = this.firstEndingAfter(from); i < this.ranges.length && this.ranges[i].from < end; i++) {
      const range = this.ranges[i];
      result += text.slice(last - from, Math.max(last, range.from) - from);
      last = Math.min(range.to, end);
    }
    return result + text.slice(last - from);
  }
}

export function withoutAddresses(before: Text, after: Text, changes: Change[]) {
  let offset = 0;
  const previous = new AddressMask(before, changes.map(([from, removed]) => ({ from, to: from + removed.length })));
  const positions = changes.map(([pos, removed, added]) => {
    const from = pos + offset;
    offset += added.length - removed.length;
    return { from, to: from + added.length };
  });
  const current = new AddressMask(after, positions);
  // Account separately for unchanged characters which enter or leave an address at an edit boundary.
  let contextDelta = previous.hiddenCharacters - current.hiddenCharacters;
  const visible = changes.map(([pos, removed, added], i): Change => {
    const oldText = previous.outside(pos, removed), newText = current.outside(positions[i].from, added);
    if (added.length !== newText.length) contextDelta += characters(added) - characters(newText);
    if (removed.length !== oldText.length) contextDelta -= characters(removed) - characters(oldText);
    return [pos, oldText, newText];
  });
  return { visible, current, contextDelta };
}

// Disk flushes can split a single typing run in the middle of the URL scheme.
export function readWritingJournal(source: string, visit: (row: JournalRow, before: Text, after: Text) => void) {
  let pending: { row: Extract<JournalRow, { 0: '+' }>; before: Text; after: Text } | undefined;
  const flush = () => {
    if (pending) visit(pending.row, pending.before, pending.after);
    pending = undefined;
  };
  const result = reconstructJournal(source, (row, before, _events, after) => {
    if (row[0] === '+' && pending && row[2] === pending.row[2] + pending.row[3].length) {
      pending.row[3] += row[3];
      const delays = pending.row[4] ??= [];
      delays.push(row[1]);
      for (const delay of row[4] ?? []) delays.push(delay);
      pending.after = after;
    } else {
      flush();
      if (row[0] === '+') pending = { row, before, after };
      else visit(row, before, after);
    }
  });
  flush();
  return result;
}
