import { ViewPlugin, EditorView, type ViewUpdate } from '@codemirror/view';
import { Transaction, type EditorState } from '@codemirror/state';
import { editorInfoField } from 'obsidian';
import type { Recorder } from './capture';

export function captureExtension(recorder: () => Recorder | undefined, allowed: (path: string) => boolean) {
  const views = new Map<EditorView, string>();
  const keys = new WeakMap<EditorView, { text: string; state: EditorState; time: number; path: string }>();
  const markdownFile = (view: EditorView) => {
    const file = view.state.field(editorInfoField, false)?.file;
    return file?.extension.toLowerCase() === 'md' ? file : null;
  };
  const filePath = (view: EditorView) => {
    const file = markdownFile(view);
    return file && allowed(file.path) ? file.path : '';
  };
  const release = (view: EditorView) => {
    keys.delete(view);
    const previous = views.get(view);
    views.delete(view);
    if (previous && ![...views.values()].includes(previous)) recorder()?.release(previous);
  };
  return [
    ViewPlugin.define(view => {
      let file = markdownFile(view);
      return {
        update(update: ViewUpdate) {
          const key = keys.get(view);
          if (update.docChanged || update.selectionSet) keys.delete(view);
          const nextFile = markdownFile(update.view);
          if (nextFile !== file) {
            release(update.view);
            file = nextFile;
            if (!update.transactions.some(transaction => transaction.annotation(Transaction.userEvent))) return;
          }
          if (!update.docChanged || !update.view.hasFocus) return;
          const path = filePath(update.view);
          if (path !== views.get(update.view)) {
            release(update.view);
            if (path) views.set(view, path);
          }
          if (path) {
            const input = key?.path === path && performance.now() - key.time <= 250 ? key : undefined;
            for (const transaction of update.transactions) {
              recorder()?.observe(path, transaction, input?.state === transaction.startState ? input.text : undefined);
            }
          }
        },
        destroy() { release(view); }
      };
    }),
    EditorView.domEventObservers({
      keydown(event, view) {
        keys.delete(view);
        if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.metaKey
          || (event.ctrlKey && !event.getModifierState('AltGraph')) || !view.hasFocus) return;
        const text = event.key === 'Enter' ? '\n' : event.key;
        if (text.length !== 1 && !(text.length === 2 && text.codePointAt(0)! > 0xffff)) return;
        const path = filePath(view);
        if (path) keys.set(view, { text, state: view.state, time: performance.now(), path });
      },
      beforeinput(event, view) {
        const { inputType } = event;
        if (!event.isTrusted || (inputType !== 'insertText' && inputType !== 'insertParagraph' && inputType !== 'insertLineBreak')) keys.delete(view);
      },
      pointerdown(_event, view) { keys.delete(view); },
      blur(_event, view) { keys.delete(view); }
    }),
    EditorView.domEventHandlers({
      copy(_event, view) {
        if (!view.hasFocus) return false;
        const path = filePath(view);
        if (path) {
          if (views.get(view) !== path) { release(view); views.set(view, path); }
          recorder()?.copy(path, view.state.doc, view.state.selection);
        }
        return false;
      }
    })
  ];
}
