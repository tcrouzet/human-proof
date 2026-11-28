import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import type { DoomedRange } from './doomed';

export const doomedRanges = StateEffect.define<readonly DoomedRange[]>();
const highlight = Decoration.mark({ class: 'human-proof-doomed' });

export const doomedHighlights = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    if (transaction.docChanged) value = Decoration.none;
    for (const effect of transaction.effects) {
      if (effect.is(doomedRanges)) value = Decoration.set(effect.value.map(range => highlight.range(range.from, range.to)));
    }
    return value;
  },
  provide: field => EditorView.decorations.from(field)
});
