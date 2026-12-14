import { t } from './i18n';
import { Text } from '@codemirror/state';

export type Change = [position: number, deleted: string, inserted: string];
export type JournalRow =
  | [2, wallTime: number, text: string, keyboardChecked?: 1]
  | ['=', wallTime: number, text: string, keyboardChecked?: 1]
  | ['@', wallTime: number, keyboardChecked?: 1]
  | ['+', delay: number, position: number, text: string, intervals?: number[]]
  | ['c', delay: number, ranges: [number, number][]]
  | ['t' | 'p' | 'x' | 'u' | 'r' | 'i' | 'd' | 'b' | 'f' | 'o' | 'm' | 'a' | 'e', delay: number, changes: Change[], userEvent?: string];

// French Typos can insert a formatted quote directly or convert one already in the text.
export function automaticQuote(removed: string, added: string): boolean {
  if (!added.length || added.length > 2) return false;
  if (added === '’' || added === '‘') return removed === '' || removed === "'";
  if (added === '“' || added === '”') return removed === '' || removed === '"' || removed === "'" || removed === '’';
  return /^(?:«[ \u00a0\u202f]?|[ \u00a0\u202f]?»)$/.test(added) && (removed === '' || removed === '"');
}

export function frenchSpacing(before: Text, pos: number, removed: string, added: string): boolean {
  if (!added || added.length > 2 || removed.length > 2) return false;
  const space = /^[\u00a0\u202f]$/;
  const punctuation = /^[:;!?]$/;
  if (space.test(added)) {
    return (removed === '' || /^[ \u00a0\u202f]$/.test(removed)) && punctuation.test(before.sliceString(pos + removed.length, pos + removed.length + 1));
  }
  if (punctuation.test(added)) return !removed && pos > 0 && space.test(before.sliceString(pos - 1, pos));
  return space.test(added[0]) && punctuation.test(added[1]) &&
    (removed === '' || removed === ' ' || removed === added[1] || removed === ' ' + added[1]);
}

export function plainLineBreaks(changes: Change[]): boolean {
  return changes.every(([, removed, added]) => added === '\n' && /^[ \t]*$/.test(removed));
}

export function journalInput(row: Extract<JournalRow, { 2: Change[] }>, keyboardChecked: boolean, before: Text): 'typing' | 'external' | 'typography' | 'lineBreak' | 'correction' | undefined {
  if (row[0] === 't' && keyboardChecked) {
    const key = row[2][0][2];
    const point = key.codePointAt(0);
    if (point !== undefined && String.fromCodePoint(point) === key && row[2].every(change => change[2] === key)) return 'typing';
  } else if (row[0] !== 'a' && row[0] !== 'e') return;
  if (row[2].every(([pos, removed, added]) => automaticQuote(removed, added) || frenchSpacing(before, pos, removed, added))) return 'typography';
  if (row[0] === 'e') {
    if (row[3] === 'input' && plainLineBreaks(row[2])) return 'lineBreak';
    if (row[3] === 'insertReplacementText' || row[3] === 'input.toolbox-correction') return 'correction';
  }
  if (row[0] !== 'e' || keyboardChecked || row[3] === 'remote') return 'external';
}

export const eventCodes: Record<string, Exclude<JournalRow[0], 2 | '=' | '@' | '+' | 'c'>> = {
  'input.type': 't', 'input.paste': 'p', 'delete.cut': 'x', undo: 'u', redo: 'r',
  'input.type.compose': 'i', delete: 'd', 'delete.backward': 'b', 'delete.forward': 'f',
  'input.drop': 'o', 'move.drop': 'm', 'input.complete': 'a'
};
const editCodes = new Set<string>(Object.values(eventCodes));

export function clipboardOrDeleteCode(event: string | undefined) {
  if (!event) return;
  const [action, detail] = event.split('.', 2);
  if (action === 'input' && detail === 'paste') return 'p';
  if (action !== 'delete') return;
  if (detail === 'cut') return 'x';
  if (detail === 'backward') return 'b';
  if (detail === 'forward') return 'f';
  return 'd';
}

// Group only individual code points, so each preserved interval maps to one transaction.
export function encodeRows(rows: JournalRow[]): string {
  const grouped: JournalRow[] = [];
  for (const row of rows) {
    const previous = grouped[grouped.length - 1];
    if (row[0] === '+' && previous?.[0] === '+' && row[2] === previous[2] + previous[3].length) {
      previous[3] += row[3];
      (previous[4] ??= []).push(row[1], ...(row[4] ?? []));
    } else if (row[0] === '+') {
      grouped.push(row[4] ? ['+', row[1], row[2], row[3], [...row[4]]] : [...row]);
    } else grouped.push(row);
  }
  return grouped.map(row => JSON.stringify(row) + '\n').join('');
}

export function reconstructJournal(source: string, visit?: (row: JournalRow, before: Text, events: number, after: Text) => void): { text: string; events: number; incompleteTail: boolean } {
  const lines = source.split('\n');
  const incompleteTail = !!lines.pop();
  let text = Text.empty, events = 0;
  const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const isArray = (value: unknown): value is unknown[] => Array.isArray(value);
  for (const line of lines) {
    const row: unknown = JSON.parse(line);
    if (!isArray(row) || row.length < 2 || !integer(row[1]) || (!events && row[0] !== 2)) {
      throw new Error(t('invalidInitialDelay'));
    }
    const code = row[0];
    const before = text;
    if (code === 2 || code === '=') {
      if ((row.length !== 3 && !(row.length === 4 && row[3] === 1)) || typeof row[2] !== 'string'
        || (code === 2 && events !== 0)) throw new Error(t('invalidInitialState'));
      text = Text.of(row[2].split('\n'));
    } else if (code === '@') {
      if (row.length !== 2 && !(row.length === 3 && row[2] === 1)) throw new Error(t('invalidResume'));
    } else if (code === '+') {
      if (row.length < 4 || row.length > 5 || !integer(row[2]) || row[2] > text.length || typeof row[3] !== 'string' || !row[3]) {
        throw new Error(t('invalidInsertion'));
      }
      const count = Array.from(row[3]).length;
      if (row[4] !== undefined ? !isArray(row[4]) || row[4].length !== count - 1 || !row[4].every(integer) : count !== 1) {
        throw new Error(t('invalidTypingIntervals'));
      }
      text = text.replace(row[2], row[2], Text.of(row[3].split('\n')));
      events += count - 1;
    } else if (code === 'c') {
      if (row.length !== 3 || !isArray(row[2]) || !row[2].length || !row[2].every(range =>
        isArray(range) && range.length === 2 && range.every(value => integer(value) && value <= text.length))) {
        throw new Error(t('invalidCopySelection'));
      }
    } else {
      if (typeof code !== 'string' || !editCodes.has(code) && code !== 'e'
        || row.length < 3 || row.length > 4 || (row.length === 4 && (code !== 'e' || typeof row[3] !== 'string'))
        || !isArray(row[2]) || !row[2].length) throw new Error(t('invalidEvent'));
      let previousEnd = 0;
      for (const change of row[2]) {
        if (!isArray(change) || change.length !== 3 || !integer(change[0]) || change[0] < previousEnd
          || typeof change[1] !== 'string' || typeof change[2] !== 'string'
          || change[0] + change[1].length > text.length || text.sliceString(change[0], change[0] + change[1].length) !== change[1]) {
          throw new Error(t('invalidChangeRange'));
        }
        previousEnd = change[0] + change[1].length;
      }
      for (const [position, deleted, inserted] of [...row[2]].reverse() as Change[]) {
        text = text.replace(position, position + deleted.length, Text.of(inserted.split('\n')));
      }
    }
    events++;
    if (visit && code === 'e' && typeof row[3] === 'string') {
      const recognized = clipboardOrDeleteCode(row[3]);
      if (recognized) {
        visit([recognized, row[1], row[2] as Change[]], before, events, text);
        continue;
      }
    }
    visit?.(row as JournalRow, before, events, text);
  }
  if (!events) throw new Error(t('missingInitialState'));
  return { text: text.toString(), events, incompleteTail };
}
