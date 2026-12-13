import type { TFile, Workspace, WorkspaceLeaf } from 'obsidian';

export class NotePanel {
  private panelContext?: { note: TFile | null };
  private viewOpening: Promise<void> = Promise.resolve();

  constructor(private readonly workspace: Workspace, private readonly types: string[],
    private readonly panelNote: (path: string) => TFile | null) {}

  private panelLeaves() {
    const { workspace } = this;
    const leaves: WorkspaceLeaf[] = [];
    for (const type of this.types) leaves.push(...workspace.getLeavesOfType(type));
    return leaves;
  }

  restore(): void {
    const path = this.panelLeaves()[0]?.getViewState().state?.path;
    if (!this.panelContext && typeof path === 'string') this.panelContext = { note: this.panelNote(path) };
  }

  noteActivated(file: TFile | null): void {
    if (!file || !this.panelContext || this.panelContext.note === file) return;
    this.panelContext = undefined;
    for (const leaf of this.panelLeaves()) leaf.detach();
  }

  open(type: string, path: string, sequence?: number): Promise<void> {
    const context = { note: this.panelNote(path) };
    this.panelContext = context;
    const opening = this.viewOpening.then(async () => {
      if (this.panelContext !== context) return;
      const { workspace } = this;
      const leaves = this.panelLeaves();
      const leaf = leaves.find(candidate => {
        const root = candidate.getRoot();
        return root !== workspace.leftSplit && root !== workspace.rightSplit;
      }) ?? workspace.getLeaf('split', 'vertical');
      await leaf.setViewState({ type, state: { path, sequence } });
      if (this.panelContext !== context) {
        if (!this.panelContext && workspace.getLeavesOfType(type).includes(leaf)) leaf.detach();
        return;
      }
      if (!workspace.getLeavesOfType(type).includes(leaf)) return;
      for (const duplicate of this.panelLeaves()) if (duplicate !== leaf) duplicate.detach();
      await workspace.revealLeaf(leaf);
    });
    this.viewOpening = opening.catch(() => {});
    return opening;
  }
}
