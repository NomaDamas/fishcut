// The timeline menu's jobs that make a file (daemon side, #1168): 정지 화면 (`media.freeze_frame`), 거꾸로 재생
// (`media.reverse`) and 편집점으로 나누기 (`media.split_cuts`). ffmpeg does the file work in the worker
// (segment-media-work.ts); no model, no network. Each job ends in one command batch, so the edit is one history
// entry, undone at once: segment.freeze, segment.reverse, or segment.split at every cut change.
import { createHash } from "node:crypto";
import { nativeReverseTarget } from "@fishcut/core/capcut/native-reverse";
import { freezeRefusal } from "@fishcut/core/capcut/seed-for";
import {
	FREEZE_DEFAULT_US,
	FREEZE_PROVIDER,
	REVERSE_PROVIDER,
} from "@fishcut/core/commands";
import {
	type Asset,
	findAsset,
	findSegment,
	frameDurationCeilUs,
	newId,
	originParams,
	type Segment,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { localTimeAtSource, sourceTime } from "@fishcut/core/planner";
import { apiError, badParams, notFound } from "./errors.ts";
import { assetFile, only } from "./job-params.ts";
import type { JobRequest, JobType, PreparedJob } from "./jobs.ts";
import type { Project } from "./project.ts";
import type { MadeFile } from "./segment-media-work.ts";

/** Scene score above which a frame starts a new cut (ffmpeg `select=gt(scene,X)`). */
export const SPLIT_CUTS_THRESHOLD = 0.3;

/** A cut change closer than this to a segment edge (or to the last cut) is dropped: no sliver segments. */
const MIN_PIECE_US = 200_000;

/** The video segment a job works on, its asset and the asset's file in the project folder. */
function videoSegment(
	project: Project,
	params: { readonly [k: string]: Json },
): { segment: Segment; asset: Asset; file: string } {
	const id = params.segment_id;
	if (typeof id !== "string" || id === "")
		throw badParams("params.segment_id is required");
	const segment = findSegment(project.doc, id)?.segment;
	if (!segment) throw notFound(`segment "${id}" does not exist`);
	const asset = findAsset(project.doc, segment.asset_id);
	if (!asset || segment.kind !== "video" || !segment.source)
		throw apiError(
			422,
			"not_video",
			`segment "${id}" does not play a video file`,
		);
	return { segment, asset, file: assetFile(project, asset).file };
}

const recipe = (value: Json) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");

const actorOf = (request: JobRequest) => (request.local ? "ai" : "human");

/**
 * A draft project's job whose edit CapCut's draft cannot take (#1554): refused at the start, before any file is made,
 * with the answer an edit gets in that case (`Project.#draftBatch`).
 */
function draftRefusal(why: string): never {
	throw apiError(
		409,
		"draft_unsupported",
		`CapCut's draft cannot take this edit yet: ${why}`,
	);
}

/** Throw the apply's first error as the job's failure (the document changed under the job, a pinned segment). */
function applied(result: ReturnType<Project["apply"]>, what: string): Json {
	if (!result.ok)
		throw new Error(
			`${what} was refused: ${result.errors[0]?.message ?? "batch rejected"}`,
		);
	return (result.entry?.id ?? null) as Json;
}

const changed = (what: string) =>
	`${what}: the 조각 or its file changed while the job ran (the draft imported again?), so nothing was put in`;

/**
 * The 조각 as a draft project's job finds it at the end (#1554): it must still play the same file it played at the
 * start (a re-import, an edit), as the CLI checks before it writes; else the job fails and the draft stays as it is.
 */
function sameClip(
	target: Project,
	segment: Segment,
	asset: Asset,
	what: string,
): Segment {
	const now = findSegment(target.doc, segment.id)?.segment;
	const file = now && findAsset(target.doc, now.asset_id);
	if (
		!now ||
		now.asset_id !== asset.id ||
		file?.source?.sha256 !== asset.source?.sha256 ||
		file?.props.duration_us !== asset.props.duration_us
	)
		throw new Error(changed(what));
	return now;
}

export const freezeFrameJob: JobType = {
	type: "media.freeze_frame",
	description: `정지 화면: take the frame of a video segment at a timeline time as a picture in media/freeze/ and put it there for duration_us (default ${FREEZE_DEFAULT_US} µs) with segment.freeze, one history entry (params: segment_id, at_us, duration_us?)`,
	prepare(project, params, request): PreparedJob {
		only(params, ["segment_id", "at_us", "duration_us"]);
		const { segment, asset, file } = videoSegment(project, params);
		const at = params.at_us;
		if (
			typeof at !== "number" ||
			!Number.isSafeInteger(at) ||
			at < segment.at_us ||
			at >= segment.at_us + segment.duration_us
		)
			throw badParams(
				`params.at_us must be an integer time inside ${segment.at_us}..${segment.at_us + segment.duration_us} µs`,
			);
		const duration = params.duration_us ?? FREEZE_DEFAULT_US;
		if (
			typeof duration !== "number" ||
			!Number.isSafeInteger(duration) ||
			duration <= 0
		)
			throw badParams("params.duration_us must be > 0");
		if (project.isDraft) {
			const why = freezeRefusal(project.doc, segment, at);
			if (why !== undefined) draftRefusal(`정지 화면: ${why}`);
		}
		const sourceUs = sourceTime(segment, at - segment.at_us);
		const name = `${asset.id}-${sourceUs}.png`;
		return {
			endsByApply: true,
			worker: {
				op: "freeze",
				file,
				source_us: sourceUs,
				out: `media/freeze/${name}`,
				project_dir: project.dir,
			},
			finish(target, raw, job) {
				const made = raw as unknown as MadeFile;
				if (target.isDraft) {
					const now = sameClip(target, segment, asset, "정지 화면");
					if (sourceTime(now, at - now.at_us) !== sourceUs)
						throw new Error(changed("정지 화면"));
				}
				const params = { asset_id: asset.id, source_us: sourceUs };
				const entry = applied(
					target.apply({
						commands: [
							{
								type: "segment.freeze",
								params: {
									segment_id: segment.id,
									at_us: at,
									duration_us: duration,
									asset: {
										kind: "image",
										name: `${asset.name ?? asset.id} 정지 화면`,
										source: {
											root: "project",
											path: made.path,
											sha256: made.sha256,
											bytes: made.bytes,
										},
										provenance: {
											provider: FREEZE_PROVIDER,
											recipe_hash: recipe({
												sha256: asset.source?.sha256 ?? "",
												...params,
											}),
											params: { ...params, ...originParams(asset) },
											job_id: job.id,
										},
										props: {
											width: made.metadata.width ?? 1,
											height: made.metadata.height ?? made.metadata.width ?? 1,
										},
									},
								},
							},
						],
						actor: actorOf(request),
						label: "정지 화면",
					}),
					"정지 화면",
				);
				return { entry, path: made.path };
			},
		};
	},
};

/** The reversal asset of `asset` over [in, out] already in the document, if any. */
function knownReversal(
	project: Project,
	asset: Asset,
	inUs: number,
	outUs: number,
): Asset | undefined {
	return project.doc.assets.find(
		(a) =>
			a.provenance?.provider === REVERSE_PROVIDER &&
			a.provenance.params?.asset_id === asset.id &&
			a.provenance.params.in_us === inUs &&
			a.provenance.params.out_us === outUs,
	);
}

export const reverseJob: JobType = {
	type: "media.reverse",
	description: `거꾸로 재생: make the reversed file of the range a video segment plays (media/reverse/, sound reversed too) and point the segment at it with segment.reverse, one history entry; on a segment that already plays a reversed file it points back at the original without making anything. In a draft project it reverses the whole file without sound, as CapCut stores it, and a 조각 outside the CLI's conditions is refused at the start (params: segment_id)`,
	prepare(project, params, request): PreparedJob {
		only(params, ["segment_id"]);
		const { segment, asset, file } = videoSegment(project, params);
		const src = segment.source as NonNullable<Segment["source"]>;
		const back =
			asset.provenance?.provider === REVERSE_PROVIDER
				? asset.provenance.params?.asset_id
				: undefined;
		// a draft project reverses the way CapCut stores it (#1554): the whole file, without sound, under the CLI's
		// conditions, asked here before anything is made (going back to the original needs no file)
		let range = { in_us: src.in_us, out_us: src.out_us };
		const native = project.isDraft && typeof back !== "string";
		if (native) {
			const target = nativeReverseTarget(project.doc, segment);
			if ("refused" in target) draftRefusal(`거꾸로 재생: ${target.message}`);
			range = { in_us: 0, out_us: target.duration };
		}
		const known =
			typeof back === "string"
				? undefined
				: knownReversal(project, asset, range.in_us, range.out_us);
		const turn = (target: Project, extra: Json) =>
			applied(
				target.apply({
					commands: [
						{
							type: "segment.reverse",
							params: {
								segment_id: segment.id,
								...(extra as { [k: string]: Json }),
							},
						},
					],
					actor: actorOf(request),
					label: "거꾸로 재생",
				}),
				"거꾸로 재생",
			);
		if (typeof back === "string" || known)
			return {
				endsByApply: true,
				worker: { op: "none" },
				finish(target) {
					const assetId = typeof back === "string" ? back : (known as Asset).id;
					return { entry: turn(target, { asset_id: assetId }), made: false };
				},
			};
		const out = `media/reverse/${asset.id}-${range.in_us}-${range.out_us}.mp4`;
		return {
			endsByApply: true,
			worker: {
				op: "reverse",
				file,
				...range,
				has_audio: !native && asset.props.has_audio !== false,
				...(native
					? {
							native: {
								duration_us: range.out_us,
								slack_us: frameDurationCeilUs(project.doc.canvas.fps),
							},
						}
					: {}),
				out,
				project_dir: project.dir,
			},
			finish(target, raw, job) {
				const made = raw as unknown as MadeFile;
				if (native) sameClip(target, segment, asset, "거꾸로 재생");
				const params = { asset_id: asset.id, ...range };
				const entry = turn(target, {
					asset: {
						id: newId("asset"),
						kind: "video",
						name: `${asset.name ?? asset.id} 거꾸로`,
						source: {
							root: "project",
							path: made.path,
							sha256: made.sha256,
							bytes: made.bytes,
						},
						provenance: {
							provider: REVERSE_PROVIDER,
							recipe_hash: recipe({
								sha256: asset.source?.sha256 ?? "",
								...params,
							}),
							params: { ...params, ...originParams(asset) },
							job_id: job.id,
						},
						props: {
							// the range's own length: the reversed range maps onto it exactly (segment.reverse)
							duration_us: range.out_us - range.in_us,
							width: made.metadata.width ?? Number(asset.props.width ?? 1),
							height: made.metadata.height ?? Number(asset.props.height ?? 1),
							has_audio: made.metadata.has_audio === true,
						},
					},
				});
				return { entry, made: true, path: made.path };
			},
		};
	},
};

/** Timeline times of the cut changes (source times of the file) inside a segment, latest first, no slivers. */
export function cutTimes(
	segment: Segment,
	sourceTimes: readonly number[],
): number[] {
	const src = segment.source;
	if (!src) return [];
	const end = segment.at_us + segment.duration_us;
	const out: number[] = [];
	let last = segment.at_us;
	for (const t of [...sourceTimes].sort((a, b) => a - b)) {
		if (!Number.isFinite(t) || t <= src.in_us || t >= src.out_us) continue;
		const at = segment.at_us + Math.round(localTimeAtSource(segment, t));
		if (at - last < MIN_PIECE_US || end - at < MIN_PIECE_US) continue;
		out.push(at);
		last = at;
	}
	return out.reverse();
}

export const splitCutsJob: JobType = {
	type: "media.split_cuts",
	description: `편집점으로 나누기: find the 편집점 of a video segment, where one 컷 ends and the next begins (ffmpeg scene score above ${SPLIT_CUTS_THRESHOLD}, no model) and split the segment there with segment.split, all in one history entry; no change found leaves the document as it is (params: segment_id, threshold? 0..1)`,
	prepare(project, params, request): PreparedJob {
		only(params, ["segment_id", "threshold"]);
		const { segment, file } = videoSegment(project, params);
		const threshold = params.threshold ?? SPLIT_CUTS_THRESHOLD;
		if (typeof threshold !== "number" || threshold <= 0 || threshold >= 1)
			throw badParams("params.threshold must be between 0 and 1");
		const src = segment.source as NonNullable<Segment["source"]>;
		return {
			endsByApply: true,
			worker: {
				op: "scenes",
				file,
				in_us: src.in_us,
				out_us: src.out_us,
				threshold,
			},
			finish(target, raw) {
				const found = (raw as { times_us?: number[] }).times_us ?? [];
				const now = findSegment(target.doc, segment.id)?.segment;
				if (!now) throw new Error(`segment "${segment.id}" is gone`);
				const times = cutTimes(now, found);
				if (times.length === 0) return { cuts: 0, entry: null };
				const entry = applied(
					target.apply({
						commands: times.map((at) => ({
							type: "segment.split",
							params: { segment_id: segment.id, at_us: at },
						})),
						actor: actorOf(request),
						label: "편집점으로 나누기",
					}),
					"편집점으로 나누기",
				);
				return { cuts: times.length, entry };
			},
		};
	},
};

export function segmentMediaJobTypes(): JobType[] {
	return [freezeFrameJob, reverseJob, splitCutsJob];
}
