// Publishing worker jobs (worker process side of publishing.ts). The worker builds its own Publisher from the data folder, reads
// the channel's token from the keychain here and nowhere else, and returns plain data: a review, or the publish record. The
// result never holds a token. A PublishError that means "nothing was sent" fails the job with `code: message` (safe text).
import { publishingDir } from "@fishcut/core/data-folder";
import type { Json } from "@fishcut/core/kernel";
import {
	type Channel,
	type FailureStep,
	INSTAGRAM_DIRECT_MAX_SECONDS,
	networkWord,
	type PinnedResolved,
	type PublishCopy,
	PublishError,
	Publisher,
	type PublishRequest,
	pinnedOf,
	storedFailure,
} from "@fishcut/core/publishing";
import { YOUTUBE_CLI_NOTICE } from "@fishcut/core/publishing/youtube-notice";
import type { WorkerJob } from "../worker.ts";

/** The request a publish job holds in its params (the daemon builds the same one to review at schedule time). */
export function requestOf(
	publisher: Publisher,
	params: { readonly [key: string]: Json },
): { request: PublishRequest; file: string; project: string } {
	const channel = publisher.store.channel(String(params.channel_id)) as
		| Channel
		| undefined;
	if (!channel) throw new PublishError("no_channel", "the channel is gone");
	return {
		file: String(params.file),
		project: String(params.project),
		request: {
			channel,
			copy: params.copy as unknown as PublishCopy,
			// the saved pinned comment templates, read now: what the review shows and the upload prints is the current text (#1867)
			pinnedTemplates: publisher.store.pinnedTemplates(),
			privacy: params.privacy as PublishRequest["privacy"],
			madeForKids: params.made_for_kids === true,
			containsSyntheticMedia: params.contains_synthetic_media === true,
			...(typeof params.publish_at === "string"
				? { publishAt: params.publish_at }
				: {}),
			...(params.instagram
				? {
						instagram:
							params.instagram as unknown as PublishRequest["instagram"],
					}
				: {}),
			...(params.tiktok
				? { tiktok: params.tiktok as PublishRequest["tiktok"] }
				: {}),
			...(params.ai_generated === true ? { isAiGenerated: true } : {}),
			...(Array.isArray(params.credits) && params.credits.length
				? {
						credits: params.credits.filter(
							(l): l is string => typeof l === "string",
						),
					}
				: {}),
			...(typeof params.language === "string" && params.language
				? { language: params.language }
				: {}),
		},
	};
}

export { publishingDir };

/**
 * The pinned comment as a review and an upload answer it (#1867): the words the person posts and pins by hand for this
 * channel (`text` is null when the video has none), where they came from, and which channel they are for.
 */
function pinnedAnswer(request: PublishRequest, pinned: PinnedResolved): Json {
	return {
		source: pinned.source,
		text: pinned.text,
		...(pinned.named ? { pinned_template: pinned.named } : {}),
		...(pinned.variant ? { variant: pinned.variant } : {}),
		channel: request.channel.name,
		platform: request.channel.platform,
	};
}

/**
 * A job's error is one text, `code: words`. The publish record it left (or the one that blocks it) is named in the words, so
 * a reader of the text alone can find the step and the service's numbers (#2223).
 */
export const fail = (error: unknown, step: FailureStep = "check"): never => {
	if (error instanceof PublishError) {
		const record =
			error.recordId && !error.message.includes(error.recordId)
				? ` (publish record ${error.recordId})`
				: "";
		const message = `${error.code}: ${error.message}${record}`;
		const { failure } = storedFailure(error, step);
		// the job's `failure` (#2222) takes its code and parts from the cause. `retryable` is for a caller that repeats a job
		// without a person: only what is safe at once. "later" (a daily limit, a block) would send a batch into the same refusal
		throw new Error(message, {
			cause: {
				code: error.code,
				message: `${error.message}${record}`,
				retryable: failure?.published === "no" && failure.retry === "now",
				details: {
					...failure,
					...(error.recordId ? { record_id: error.recordId } : {}),
				},
			},
		});
	}
	// the words of an unexpected error can hold an address or a token: only its kind is shown
	throw new Error(
		`publish_failed: the job stopped unexpectedly (${networkWord(error)}; its words are not shown: they could hold a secret)`,
	);
};

export const publishReviewWorker: WorkerJob = {
	type: "publish.review",
	async run(params, ctx) {
		const publisher = new Publisher({ dir: publishingDir(ctx.dataDir) });
		try {
			const { request, file } = requestOf(publisher, params);
			ctx.progress(0.2, "hashing the file");
			const r = await publisher.review(request, file);
			return {
				file: r.file,
				lines: r.review.lines,
				problems: r.review.problems,
				approval: r.review.hash,
				...(request.channel.platform === "youtube"
					? { upload_notice: YOUTUBE_CLI_NOTICE }
					: {}),
				// Instagram: how the reel would be sent ("drive" or "direct"; null for the other services) and the direct
				// upload's limit, so the panel shows them without a second copy of the number (#1591)
				delivery: r.review.delivery,
				direct_limit_seconds: INSTAGRAM_DIRECT_MAX_SECONDS,
				// the comment to post and pin by hand: never sent, not part of the approval hash (#1867)
				pinned_comment: pinnedAnswer(request, r.review.pinned),
			} as unknown as Json;
		} catch (error) {
			return fail(error);
		}
	},
};

export const publishUploadWorker: WorkerJob = {
	type: "publish.upload",
	async run(params, ctx) {
		const publisher = new Publisher({ dir: publishingDir(ctx.dataDir) });
		try {
			const { request, file, project } = requestOf(publisher, params);
			const record = await publisher.upload(
				request,
				file,
				String(params.approval),
				{
					project,
					progress: (f, m) => ctx.progress(f, m),
					signal: ctx.signal,
				},
			);
			if (record.status !== "complete")
				ctx.notice(
					`the publish is ${record.status}: ${record.error?.message ?? ""} (publish record ${record.id})`,
				);
			if (record.warning) ctx.notice(record.warning.message);
			// the upload took the same words through `problems`, so this resolves without a problem; the CLI prints them after
			// a `complete` record (a service cannot pin a comment, the person posts and pins it by hand)
			return {
				record,
				pinned_comment: pinnedAnswer(request, pinnedOf(request)),
			} as unknown as Json;
		} catch (error) {
			return fail(error);
		}
	},
};

export const publishMetricsWorker: WorkerJob = {
	type: "publish.metrics",
	async run(params, ctx) {
		const publisher = new Publisher({ dir: publishingDir(ctx.dataDir) });
		try {
			ctx.progress(0.3, "asking the service");
			const snapshot = await publisher.fetchMetrics(
				String(params.record),
				ctx.signal,
			);
			return { snapshot } as unknown as Json;
		} catch (error) {
			return fail(error, "read");
		}
	},
};

export const PUBLISH_WORKER_JOBS: readonly WorkerJob[] = [
	publishReviewWorker,
	publishUploadWorker,
	publishMetricsWorker,
];
