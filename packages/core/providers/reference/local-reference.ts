// The local reference analysis provider: the reference analysis code (python/analyze_ref.py) behind the
// file-in/file-out contract.
//   편집점: analyze_ref.cuts (ffmpeg scene score on the lower part of the frame, flicker merged)
//   전사:   analyze_ref.transcribe (the pinned whispermlx command, whole-audio segments, checked timestamps)
// The shim python/reference_job.py only translates the request file into those calls.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import { missingWeights, onPath, UvScriptProvider } from "../local.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import type {
	ReferenceAnalysis,
	ReferenceRequest,
	ReferenceResult,
} from "./types.ts";

interface RawResult {
	/** Cut boundaries in seconds, as analyze_ref.cuts returns them: 0, the 편집점, the end. */
	cuts: number[];
	/** [start s, end s, text] per transcribed line. */
	lines: [number, number, string][];
	transcript_source: string | null;
}

/** µs from seconds, rounded to the microsecond. */
const us = (s: number) => Math.round(s * 1e6);

export class LocalReferenceProvider
	extends UvScriptProvider
	implements ReferenceAnalysis
{
	readonly id = "local-reference";
	readonly label = "영상 분석";
	readonly description =
		"이 기기에서 편집점을 찾고 말한 것을 시각과 함께 글로 옮깁니다.";
	readonly capabilities = [CAPABILITIES.referenceAnalysis];

	protected readonly script = join(
		import.meta.dir,
		"python",
		"reference_job.py",
	);

	async analyze(
		req: ReferenceRequest,
		ctx: RunContext,
	): Promise<ReferenceResult> {
		if (req.transcript) {
			if (!onPath("uvx"))
				throw new ProviderError(
					"tool_missing",
					"uvx is not on PATH (the transcriber runs through it); run without the transcript for 편집점 only",
				);
			const missing = missingWeights(req.model.weights);
			if (missing.length > 0)
				throw new ProviderError(
					"model_missing",
					`model weights not in the local cache: ${missing.join(", ")}; run without the transcript for 편집점 only`,
				);
		}
		const raw = await this.exchange<RawResult>(
			"reference",
			{
				video: req.video,
				duration_s: req.duration_us / 1e6,
				language: req.language,
				transcript: req.transcript,
				work_dir: ctx.workDir,
			},
			ctx,
		);
		return readRaw(raw, req.duration_us);
	}
}

/** Check the program's answer and turn it into µs: 편집점 strictly inside the video, lines in order. */
export function readRaw(raw: RawResult, duration_us: number): ReferenceResult {
	if (!Array.isArray(raw?.cuts) || !Array.isArray(raw.lines))
		throw new ProviderError("bad_result", "the result has no cuts or lines");
	const cuts_us: number[] = [];
	for (const t of raw.cuts) {
		if (typeof t !== "number" || !Number.isFinite(t))
			throw new ProviderError(
				"bad_result",
				`cut time ${String(t)} is not a number`,
			);
		const at = us(t);
		if (at <= 0 || at >= duration_us) continue; // the start and the end are not 편집점
		if (cuts_us.length > 0 && at <= (cuts_us.at(-1) ?? 0))
			throw new ProviderError("bad_result", "cut times are not ascending");
		cuts_us.push(at);
	}
	const lines = raw.lines.map((row, i) => {
		const [start, end, text] = row;
		if (
			typeof start !== "number" ||
			typeof end !== "number" ||
			typeof text !== "string" ||
			!(end > start) ||
			start < 0
		)
			throw new ProviderError(
				"bad_result",
				`transcript line ${i + 1} is malformed`,
			);
		return {
			start_us: us(start),
			end_us: Math.min(us(end), duration_us),
			text: text.trim(),
		};
	});
	return {
		cuts_us,
		lines: lines.filter((l) => l.text !== ""),
		transcript_source:
			typeof raw.transcript_source === "string" ? raw.transcript_source : null,
	};
}
