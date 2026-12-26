// Capability "video_ai_edit" (AI 영상 편집, docs/glossary.md, #1169): one video file, a source range and the edit
// (`AI_EDITS` in packages/core/protocol/video-edits.ts: 품질 보정, AI 삭제, AI 확장, AI 리믹스, 시선 맞춤, 입 모양
// 일치, 재조명, 자동 리프레임, AI 움직임, 카메라 트래킹, 인물 보정) with its options in, one video file of the
// range's length out. Plain fields; no document. No provider is registered (no paid API, no cloud, no big download
// without asking): a provider module (FISHCUT_PROVIDER_MODULES) adds one and models whose `params.edits` lists
// the edit ids they serve, and the daemon's `video.ai_edit` job (apps/server/src/video-edit-jobs.ts) runs it.
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface AiEditRequest {
	readonly model: ModelEntry;
	/** An `AI_EDITS` id. */
	readonly edit: string;
	/** The edit's own options (e.g. a prompt, a strength), passed through as given. */
	readonly options: { readonly [key: string]: string | number | boolean };
	/** Absolute path of the video. */
	readonly input: string;
	/** Source range to edit, µs of the input. */
	readonly range: { readonly in_us: number; readonly out_us: number };
	/** Absolute path of the video file to write (mp4, or webm when it has alpha). */
	readonly out: string;
}

export interface AiEditResult {
	readonly path: string;
}

export interface VideoAiEdit {
	edit(req: AiEditRequest, ctx: RunContext): Promise<AiEditResult>;
}

/** The edit ids a model serves (`params.edits`); empty when it names none. */
export function modelEdits(model: ModelEntry): string[] {
	const e = model.params.edits;
	return Array.isArray(e)
		? e.filter((x): x is string => typeof x === "string")
		: [];
}
