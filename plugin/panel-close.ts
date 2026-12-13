import { setIcon, setTooltip, type ItemView } from 'obsidian';

export function addPanelClose(view: ItemView, label: string): void {
  const button = view.containerEl.createEl('button', {
    cls: ['clickable-icon', 'human-proof-panel-close'],
    attr: { type: 'button', 'aria-label': label }
  });
  view.contentEl.before(button);
  setIcon(button, 'x');
  setTooltip(button, label);
  view.registerDomEvent(button, 'click', () => view.leaf.detach());
  view.register(() => button.remove());
}
