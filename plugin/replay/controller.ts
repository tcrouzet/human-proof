import { t } from '../i18n';
import { applyStep, getStateAt, reverseStep } from './recording/engine';
import { RecordingError } from './recording/errors';
import type { RecordingFile } from './recording/types';
import { validateRecordingShape } from './recording/validation';
export const PLAYBACK_RATES: readonly number[] = [0.25, 0.5, 1, 2, 4, 8, 10, 16, 32];

export interface Scheduler {
  set(callback: () => void, delay: number): unknown;
  clear(handle: unknown): void;
}

export interface ReplayState {
  sequence: number;
  text: string;
  lastSequence: number;
  rate: number;
  playing: boolean;
  pendingSequence: number | null;
  error: string | null;
  pauseMs: number | null;
}

export class ReplayController {
	readonly recording: RecordingFile;
	readonly finalText: string;
	private sequence = 0;
	private text: string;
	private rate = 10;
	private playing = false;
	private pauseMs: number | null = null;
	private error: string | null = null;
	private disposed = false;
	private tick: unknown;
	private tickGeneration = 0;
	private seek: unknown;
	private seekGeneration = 0;
	private pending: number | null = null;
	private listeners = new Set<() => void>();

	constructor(recording: RecordingFile, private clock: Scheduler, private delays: readonly number[], private pauseThresholdMs = 5000) {
		validateRecordingShape(recording);
		if (!Number.isFinite(pauseThresholdMs) || pauseThresholdMs <= 0) throw new RangeError(t('invalidReplayPause'));
		if (delays.length !== recording.steps.length || delays.some(delay => !Number.isSafeInteger(delay) || delay < 0)) throw new Error(t('invalidReplayDelays'));
		this.delays = Object.freeze([...delays]);
		// Own and freeze the model; a caller cannot later alter the playing history.
		this.recording = Object.freeze({ ...recording, steps: Object.freeze(recording.steps.map((step) =>
			Object.freeze({ ...step, changes: Object.freeze(step.changes.map((change) => Object.freeze({ ...change }))) }))),
		});
		this.finalText = getStateAt(this.recording, this.recording.steps.length);
		this.text = this.recording.initialText;
	}

	get state(): ReplayState {
		return {
			sequence: this.sequence, text: this.text, lastSequence: this.recording.steps.length,
			rate: this.rate, playing: this.playing, pendingSequence: this.pending, error: this.error, pauseMs: this.pauseMs,
		};
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	}

	private changed(): void { if (!this.disposed) this.listeners.forEach((listener) => listener()); }

	private check(sequence: number): void {
		if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > this.recording.steps.length) {
			throw new RecordingError('sequence', t('invalidSequence'));
		}
	}

	private move(sequence: number): void {
		if (this.disposed || this.error) return;
		try {
			let text: string;
			if (sequence === this.sequence + 1) {
				const step = this.recording.steps[this.sequence];
				if (!step) return;
				text = applyStep(this.text, step);
			} else if (sequence === this.sequence - 1) {
				const step = this.recording.steps[sequence];
				if (!step) return;
				text = reverseStep(this.text, step);
			} else text = getStateAt(this.recording, sequence);
			this.text = text;
			this.sequence = sequence;
			if (sequence === this.recording.steps.length) this.stopClock();
		} catch (error) {
			this.stopClock();
			this.cancelSeek();
			this.error = error instanceof RecordingError ? error.message : 'Replay could not reconstruct this step.';
		}
		this.changed();
	}

	select(sequence: number): void {
		this.check(sequence);
		if (this.disposed) return;
		this.stopClock();
		this.cancelSeek();
		this.move(sequence);
	}

	previous(): void { this.commitSeek(); this.select(Math.max(0, this.sequence - 1)); }
	next(): void { this.commitSeek(); this.select(Math.min(this.recording.steps.length, this.sequence + 1)); }

	requestSeek(sequence: number): void {
		this.check(sequence);
		if (this.disposed || this.error) return;
		this.stopClock();
		this.cancelSeek();
		this.pending = sequence;
		const generation = this.seekGeneration;
		this.seek = this.clock.set(() => {
			if (this.disposed || generation !== this.seekGeneration) return;
			this.commitSeek();
		}, 16);
		this.changed();
	}

	commitSeek(): void {
		const sequence = this.pending;
		this.cancelSeek();
		if (sequence !== null && !this.disposed) this.move(sequence);
	}

	private cancelSeek(): void {
		if (this.seek !== undefined) this.clock.clear(this.seek);
		this.seek = undefined;
		this.pending = null;
		this.seekGeneration++;
	}

	play(): void {
		this.commitSeek();
		if (this.disposed || this.error || this.playing || this.sequence >= this.recording.steps.length) return;
		this.playing = true;
		this.schedule();
		this.changed();
	}

	/** The transport action rewinds at the endpoint, ready for another play. */
	togglePlayback(): void {
		this.commitSeek();
		if (this.disposed || this.error || this.recording.steps.length === 0) return;
		if (this.playing) this.pause();
		else if (this.sequence === this.recording.steps.length) this.select(0);
		else this.play();
	}

	pause(): void { this.commitSeek(); this.stopClock(); this.changed(); }

	setRate(rate: number): void {
		if (!Number.isFinite(rate) || !PLAYBACK_RATES.includes(rate)) throw new RangeError(t('unsupportedRate'));
		if (this.disposed) return;
		this.commitSeek();
		if (this.pauseMs !== null && this.pauseMs > this.pauseThresholdMs) {
			this.rate = rate;
			this.changed();
			return;
		}
		const wasPlaying = this.playing;
		this.stopClock();
		this.rate = rate;
		this.playing = wasPlaying;
		if (wasPlaying) this.schedule();
		this.changed();
	}

	setPauseThreshold(milliseconds: number): void {
		if (!Number.isFinite(milliseconds) || milliseconds <= 0) throw new RangeError(t('invalidReplayPause'));
		this.pauseThresholdMs = milliseconds;
		this.setRate(this.rate);
	}

	private stopClock(): void {
		if (this.tick !== undefined) this.clock.clear(this.tick);
		this.tick = undefined;
		this.playing = false;
		this.pauseMs = null;
		this.tickGeneration++;
	}

	private schedule(): void {
		if (this.tick !== undefined || !this.playing || this.disposed) return;
		const generation = this.tickGeneration;
		const delay = this.delays[this.sequence];
		this.pauseMs = delay > this.pauseThresholdMs ? delay : null;
		this.tick = this.clock.set(() => {
			if (this.disposed || !this.playing || generation !== this.tickGeneration) return;
			this.tick = undefined;
			this.pauseMs = null;
			this.move(this.sequence + 1);
			if (this.playing) this.schedule();
		}, this.pauseMs === null ? delay / this.rate : 3000);
		if (this.pauseMs !== null) this.changed();
	}

	dispose(): void {
		this.disposed = true;
		this.stopClock();
		this.cancelSeek();
		this.listeners.clear();
	}
}
