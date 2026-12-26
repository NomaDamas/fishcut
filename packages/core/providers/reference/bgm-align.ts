// The 원곡 구간 provider: finds where a reference's sound sits inside the original song, and its level, fades and
// ducking, with python/bgm_align_job.py (chroma features, a speed search and a cover-tolerant DTW; numpy only, pinned).
// File in, JSON out like every local provider: the program never sees the video document.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import { UvScriptProvider } from "../local.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import type {
	AlignInput,
	AlignResult,
	ReferenceBgmAlignment,
} from "./bgm-types.ts";

export class BgmAlignProvider
	extends UvScriptProvider
	implements ReferenceBgmAlignment
{
	readonly id = "bgm-aligner";
	readonly label = "원곡 구간 맞추기";
	readonly description =
		"이 기기에서 영상 속 소리가 원곡의 어느 구간인지 맞춰 봅니다(속도가 바뀐 곡과 커버곡 포함).";
	readonly capabilities = [CAPABILITIES.referenceBgmAlignment];

	protected readonly script = join(
		import.meta.dir,
		"python",
		"bgm_align_job.py",
	);

	async align(req: AlignInput, ctx: RunContext): Promise<AlignResult> {
		if (req.references.length === 0)
			throw new ProviderError(
				"bad_request",
				`${this.id}: no reference sound to place`,
			);
		const raw = await this.exchange<AlignResult>("align", req, ctx);
		if (
			typeof raw !== "object" ||
			raw === null ||
			typeof raw.speed !== "number" ||
			typeof raw.original_start_us !== "number" ||
			typeof raw.confidence !== "number"
		)
			throw new ProviderError(
				"bad_result",
				`${this.id}: the result has no placement`,
			);
		return raw;
	}
}
