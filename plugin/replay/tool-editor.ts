import { RangeSet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { t } from '../i18n';
import type { RecordingStep } from './recording/types';
import type { ToolHistory } from './tool-history';

class ToolDeletion extends WidgetType {
  constructor(private readonly resumed = false) { super(); }

  toDOM(view: EditorView): HTMLElement {
    const label = t(this.resumed ? 'replayResumeDeleted' : 'replayToolDeletion');
    return view.dom.ownerDocument.createDocumentFragment().createSpan({
      cls: this.resumed ? 'human-proof-resume-edit' : 'human-proof-tool-edit', text: '−', attr: { title: label, 'aria-label': label }
    });
  }
}

const inserted = Decoration.mark({ class: 'human-proof-tool-edit' });
const deleted = Decoration.widget({ widget: new ToolDeletion(), side: 1 });
const resumeDeletion = Decoration.widget({ widget: new ToolDeletion(true), side: 1 });
const setMarks = StateEffect.define<DecorationSet>();
const savedMarks = new WeakMap<ReturnType<ToolHistory['at']>, DecorationSet>();

const savedResumeMarks = new WeakMap<ReturnType<ToolHistory['at']>, DecorationSet>();

export function toolMarks(history?: ToolHistory, step?: RecordingStep) {
  if (!history || !step) return setMarks.of(Decoration.none);
  const spans = history.at(step.sequence);
  let marks = savedMarks.get(spans);
  if (!marks) {
    marks = Decoration.set(spans.map(span => inserted.range(span.from, span.to)));
    savedMarks.set(spans, marks);
  }
  if (history.resumed.length) {
    let highlights = savedResumeMarks.get(history.resumed);
    if (!highlights) {
      const mark = Decoration.mark({ class: 'human-proof-resume-edit', attributes: { title: t('replayResumeAdded') } });
      highlights = Decoration.set(history.resumed.map(span => mark.range(span.from, span.to)));
      savedResumeMarks.set(history.resumed, highlights);
    }
    marks = RangeSet.join([marks, highlights]);
  }
  if (step.kind === 'resume') {
    const markers = history.resume(step).deletions.map(position => resumeDeletion.range(position));
    if (markers.length) marks = marks.update({ add: markers });
  } else if (history.toolSteps.has(step.sequence)) {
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
