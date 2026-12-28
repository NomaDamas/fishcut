// VisualComposition: render a HyperFrames composition (an HTML folder whose root element carries
// `data-composition-id`, docs/glossary.md "컴포지션") into one clip. The request is plain data (which folder, which
// file, where to write, alpha or not); the result is the clip file and what ffprobe read from it. A provider never
// sees the video document. The daemon (apps/server/src/composition-jobs.ts) turns the clip into one asset and one
// segment.
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface CompositionRequest {
	readonly model: ModelEntry;
	/** Absolute folder of the composition (the HyperFrames project folder, e.g. `<project>/hf`). Read only. */
	readonly dir: string;
	/** Entry file inside `dir`, relative (default `index.html`). */
	readonly entry?: string;
	/** true: VP9 alpha WebM (the composition's transparent parts stay transparent); false: H.264 MP4. */
	readonly alpha: boolean;
	/** Absolute path of the clip to write (`.webm` when alpha, `.mp4` otherwise). Its folder is created. */
	readonly out: string;
}

export interface CompositionClip {
	/** Absolute path of the clip. */
	readonly file: string;
	readonly frames: number;
	readonly fps: number;
	readonly w: number;
	readonly h: number;
	readonly duration_us: number;
	readonly alpha: boolean;
	/** The composition's own sound (an `<audio>` mix) comes through in the clip. */
	readonly has_audio: boolean;
	readonly sha256: string;
	readonly bytes: number;
	/** Hash of what made the clip (composition files, model params, HyperFrames pin), for provenance. */
	readonly recipe: string;
	/** The GPU mode the render used ("software" or "hardware"), recorded because it changes the pixels (#883). */
	readonly browser_gpu: string;
}

export interface VisualComposition {
	renderComposition(
		req: CompositionRequest,
		ctx: RunContext,
	): Promise<CompositionClip>;
}

/** What the root element of a composition declares: size, length and frame rate (no provider needed). */
export interface CompositionOutline {
	readonly id: string;
	readonly w: number;
	readonly h: number;
	readonly fps: number;
	readonly duration_us: number;
}

const ROOT_TAG =
	/<[a-zA-Z][^<>]*\sdata-composition-id\s*=\s*["']([^"']*)["'][^<>]*>/;

function attr(tag: string, name: string): string | undefined {
	const m = new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag);
	return m?.[1];
}

/**
 * Reads the first element with `data-composition-id` (the root composition): `data-width`, `data-height`,
 * `data-duration` (seconds) and `data-fps` (default 30, as HyperFrames does). Throws on a missing root or a bad value.
 */
export function compositionOutline(html: string): CompositionOutline {
	const m = ROOT_TAG.exec(html);
	if (!m) throw new Error("no element with data-composition-id");
	const tag = m[0];
	const id = m[1] ?? "";
	if (!id) throw new Error("data-composition-id is empty");
	const positive = (name: string, fallback?: number): number => {
		const raw = attr(tag, name);
		if (raw === undefined) {
			if (fallback !== undefined) return fallback;
			throw new Error(`the root composition has no ${name}`);
		}
		const v = Number(raw);
		if (!Number.isFinite(v) || v <= 0)
			throw new Error(`${name}="${raw}" must be a positive number`);
		return v;
	};
	const w = positive("data-width");
	const h = positive("data-height");
	if (!Number.isInteger(w) || !Number.isInteger(h))
		throw new Error("data-width and data-height must be whole pixels");
	const fps = positive("data-fps", 30);
	const seconds = positive("data-duration");
	return { id, w, h, fps, duration_us: Math.round(seconds * 1_000_000) };
}
