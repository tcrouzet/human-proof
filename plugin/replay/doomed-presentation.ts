import { t } from '../i18n';
import type { ReplayController } from './controller';
import type { DoomedComparison, DoomedRange } from './doomed';

export const DOOMED_CACHE_LIMITS = Object.freeze({ entries: 16, ranges: 4096 });
export interface DoomedDisplay {
  readonly enabled: boolean;
  readonly ranges: readonly DoomedRange[];
  readonly message: string;
  readonly snapshot?: { sequence: number; text: string };
}
type Comparison = DoomedComparison | { readonly status: 'unavailable'; readonly reason: 'error' };
const noRanges: readonly DoomedRange[] = Object.freeze([]);

export class DoomedPresentation {
  private player?: ReplayController;
  private enabled = false;
  private cache = new Map<number, Comparison>();
  private rangeCount = 0;
  private generation = 0;
  private activeSequence?: number;
  private pending = false;
  private last?: { sequence: number; text: string; result: Comparison };

  constructor(private readonly compare: (text: string, finalText: string) => Promise<DoomedComparison>, private readonly changed: () => void) {}

  bind(player: ReplayController | undefined): void {
    if (player === this.player) return;
    this.dispose();
    this.player = player;
  }

  toggle(): void {
    this.setEnabled(!this.enabled);
  }

  setEnabled(enabled: boolean): void {
    if (!this.player || enabled === this.enabled) return;
    if (!enabled) {
      const player = this.player;
      this.dispose();
      this.player = player;
    }
    this.enabled = enabled;
  }

  get display(): DoomedDisplay {
    this.pending = false;
    if (!this.enabled || !this.player) return { enabled: false, ranges: noRanges, message: '' };
    const state = this.player.state;
    const cached = this.last?.sequence === state.sequence ? this.last.result : this.cache.get(state.sequence);
    if (cached) {
      if (this.cache.has(state.sequence)) {
        this.cache.delete(state.sequence);
        this.cache.set(state.sequence, cached);
      }
      return { enabled: true, ranges: cached.status === 'ready' ? cached.ranges : noRanges,
        message: cached.status === 'unavailable' ? t('doomedStepUnavailable') : '' };
    }
    if (this.activeSequence !== state.sequence) this.pending = true;
    this.run();
    if (state.playing && state.pauseMs === null && this.last && this.last.sequence <= state.sequence) {
      return { enabled: true, ranges: this.last.result.status === 'ready' ? this.last.result.ranges : noRanges,
        message: this.last.result.status === 'unavailable' ? t('doomedStepUnavailable') : '',
        snapshot: { sequence: this.last.sequence, text: this.last.text } };
    }
    return { enabled: true, ranges: noRanges, message: t('doomedComparing') };
  }

  private run(): void {
    if (this.activeSequence !== undefined || !this.pending || !this.player || !this.enabled) return;
    const request = this.player.state;
    const finalText = this.player.finalText;
    const generation = this.generation;
    this.pending = false;
    this.activeSequence = request.sequence;
    void Promise.resolve().then(() => generation === this.generation ? this.compare(request.text, finalText) : undefined)
      .catch((): Comparison => ({ status: 'unavailable', reason: 'error' })).then(result => {
        if (generation !== this.generation || result === undefined) return;
        this.activeSequence = undefined;
        this.remember(request.sequence, request.text, result);
        if (this.enabled && this.player && (this.player.state.playing || this.player.state.sequence === request.sequence)) this.changed();
        this.run();
      });
  }

  private remember(sequence: number, text: string, result: Comparison): void {
    const previous = this.cache.get(sequence);
    if (previous?.status === 'ready') this.rangeCount -= previous.ranges.length;
    this.cache.delete(sequence);
    this.cache.set(sequence, result);
    if (result.status === 'ready') this.rangeCount += result.ranges.length;
    while (this.cache.size > DOOMED_CACHE_LIMITS.entries || this.rangeCount > DOOMED_CACHE_LIMITS.ranges) {
      const oldest = this.cache.keys().next().value as number;
      const removed = this.cache.get(oldest)!;
      if (removed.status === 'ready') this.rangeCount -= removed.ranges.length;
      this.cache.delete(oldest);
    }
    this.last = { sequence, text, result };
  }

  dispose(): void {
    this.generation++;
    this.player = undefined;
    this.enabled = false;
    this.pending = false;
    this.activeSequence = undefined;
    this.last = undefined;
    this.cache.clear();
    this.rangeCount = 0;
  }
}
