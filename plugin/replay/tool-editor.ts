import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { t } from '../i18n';
import type { RecordingStep } from './recording/types';
import type { ToolHistory } from './tool-history';

class ToolDeletion extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    return view.dom.ownerDocument.createDocumentFragment().createSpan({
      cls: 'human-proof-tool-edit', text: '−', attr: { title: t('replayToolDeletion'), 'aria-label': t('replayToolDeletion') }
    });
  }
}

const inserted = Decoration.mark({ class: 'human-proof-tool-edit' });
const deleted = Decoration.widget({ widget: new ToolDeletion(), side: 1 });
const setMarks = StateEffect.define<DecorationSet>();
const savedMarks = new WeakMap<ReturnType<ToolHistory['at']>, DecorationSet>();

export function toolMarks(history?: ToolHistory, step?: RecordingStep) {
  if (!history || !step) return setMarks.of(Decoration.none);
  const spans = history.at(step.sequence);
  let marks = savedMarks.get(spans);
  if (!marks) {
    marks = Decoration.set(spans.map(span => inserted.range(span.from, span.to)));
    savedMarks.set(spans, marks);
  }
  if (history.toolSteps.has(step.sequence)) {
    const markers = step.changes.filter(change => change.deletedText && !change.insertedText)
      .map(change => deleted.range(change.fromAfter));
    if (markers.length) marks = marks.update({ add: markers });
  }
  return setMarks.of(marks);
}

export const toolHighlights = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setMarks)) return effect.value;
    return value;
  },
  provide: field => EditorView.decorations.from(field)
});
