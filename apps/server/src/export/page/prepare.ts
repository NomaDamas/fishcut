// Prepare a single output frame without changing the export's frame sequence or drawing operations.
import { type FrameLookup, pictureKey } from "@fishcut/core/compositor";
import type { FramePlan } from "@fishcut/core/planner";

export interface PictureSource<Image> {
	get(sourceUs: number): Promise<Image>;
	release(keepFrom: number): void;
}

/** The export renderer's grouping: one stream per (asset, segment). Two segments of one file at different source
 *  times never share a decoder, which jumped between them and closed the picture it had just handed to the other
 *  segment (#1145). */
export function streamKey(asset: string, segment: string): string {
	return `${asset}\u0000${segment}`;
}

/** Distinct sources may decode in parallel; each source advances in ascending source time. `group` names the
 * source an op reads from `sources` (default: its asset id, one source per asset).
 * Repeated layers at the same source time share one get() result. A source may return a mutable
 * picture (the existing video-element path); this does not add snapshots or alter that ownership contract.
 */
export async function preparePictures<Image>(
	plan: FramePlan,
	sources: ReadonlyMap<string, PictureSource<Image>>,
	group: (asset: string, segment: string) => string = (asset) => asset,
): Promise<FrameLookup<Image>> {
	const images = new Map<string, Image>();
	const need = new Map<
		string,
		{
			asset: string;
			min: number;
			requests: { frame: number; time: number; segment: string }[];
		}
	>();
	for (const op of plan.ops) {
		if (op.kind !== "video" && op.kind !== "image") continue;
		const key = group(op.source, op.segment_id);
		// the op's own frame, then its 모션 블러 samples (frames of the same asset around it)
		const frames =
			op.kind === "video"
				? [
						{ frame: op.frame, time: op.source_us },
						...(op.samples ?? []).map((s) => ({
							frame: s.frame,
							time: s.source_us,
						})),
					]
				: [{ frame: 0, time: 0 }];
		for (const { frame, time } of frames) {
			let wanted = need.get(key);
			if (!wanted) {
				wanted = { asset: op.source, min: time, requests: [] };
				need.set(key, wanted);
			}
			wanted.min = Math.min(wanted.min, time);
			wanted.requests.push({ frame, time, segment: op.segment_id });
		}
	}
	for (const [key, wanted] of need) {
		const src = sources.get(key);
		if (!src) throw new Error(`no source for asset ${wanted.asset}`);
		src.release(wanted.min);
	}
	await Promise.all(
		[...need].map(async ([key, wanted]) => {
			const id = wanted.asset;
			const src = sources.get(key) as PictureSource<Image>;
			const requests = wanted.requests;
			const first = requests[0];
			if (requests.length === 1 && first) {
				images.set(
					pictureKey(id, first.segment, first.time),
					await src.get(first.time),
				);
				return;
			}
			// Decode forward, but retain each exact segment/time identity even when timeline frame numbers collide.
			requests.sort((a, b) => a.time - b.time);
			let at: number | undefined;
			let image: Image | undefined;
			for (const request of requests) {
				if (request.time !== at) {
					image = await src.get(request.time);
					at = request.time;
				}
				images.set(
					pictureKey(id, request.segment, request.time),
					image as Image,
				);
			}
		}),
	);
	return (source, frame, segment, sourceUs) => {
		const image = images.get(pictureKey(source, segment, sourceUs));
		if (!image) throw new Error(`no picture for ${source} frame ${frame}`);
		return image;
	};
}
