import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { setIcon } from 'obsidian';
import { getLocale, t } from '../i18n';

export class PauseMarker extends WidgetType {
  constructor(private readonly milliseconds: number, private readonly pause: () => void) { super(); }

  eq(other: PauseMarker): boolean { return this.milliseconds === other.milliseconds; }

  toDOM(view: EditorView): HTMLElement {
    const duration = new Intl.NumberFormat(getLocale(), {
      style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 1
    }).format(this.milliseconds / 1000);
    const button = view.dom.ownerDocument.createDocumentFragment().createEl('button', { cls: 'human-proof-replay-pause',
      attr: { type: 'button', 'aria-label': t('replayLongPause', { duration }) } });
    setIcon(button.createSpan({ attr: { 'aria-hidden': 'true' } }), 'pause');
    button.createSpan({ text: duration });
    button.onclick = this.pause;
    return button;
  }
}

export const setPauseMarker = StateEffect.define<PauseMarker | null>();
export const pauseMarkers = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setPauseMarker)) return effect.value
        ? Decoration.set([Decoration.widget({ widget: effect.value, side: 1 }).range(transaction.newSelection.main.head)])
        : Decoration.none;
    }
    return value.map(transaction.changes);
  },
  provide: field => EditorView.decorations.from(field)
});
