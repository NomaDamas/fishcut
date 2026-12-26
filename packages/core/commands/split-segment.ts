import {
	newId,
	type Props,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import { animationField } from "../kinds/segment-animation.ts";
import { CommandHandler } from "./command.ts";
import {
	insertSegments,
	locateSegment,
	markEdited,
	type SegmentLocation,
	sliceSegmentTime,
	updateSegment,
	without,
} from "./edit.ts";
import type { Params } from "./params.ts";
import { badParam, type CommandContext, conflict } from "./types.ts";

/**
 * A half's props after a cut: the edge that is now the cut loses its fade (set to 0) and its 조각 애니메이션
 * (left keeps in, right keeps out, both keep a combo).
 */
function halfProps(props: Props, lost: "in" | "out"): Props {
	const next: { [field: string]: Props[string] } = { ...props };
	const fade = lost === "in" ? "fade_in_us" : "fade_out_us";
	if (fade in next) next[fade] = 0;
	const f = animationField(lost);
	delete next[f.preset];
	delete next[f.duration];
	return next;
}

export class SplitSegmentCommand extends CommandHandler {
	readonly type = "segment.split";
	readonly description =
		"Cut a segment in two at a timeline time; both halves keep the asset. A 도형 (solid) cuts the 워터마크 across the cut with it, and those after the cut go to the right half";
	readonly params = {
		segment_id: "Segment to cut",
		at_us: "Timeline time of the cut, strictly inside the segment",
		new_id: "Optional id of the right half",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const at = p.int("at_us");
		const rightId = p.optString("new_id") ?? newId("seg");
		p.done();
		const s = loc.segment;
		const offset = at - s.at_us;
		if (offset <= 0 || offset >= s.duration_us)
			badParam(
				"at_us",
				`the cut must fall strictly inside ${s.at_us}..${s.at_us + s.duration_us} µs`,
			);
		if (doc.tracks.some((t) => t.segments.some((x) => x.id === rightId)))
			conflict("new_id", `segment "${rightId}" already exists`);
		let next = splitSegment(doc, loc, at, rightId, ctx);
		if (s.kind !== "solid") return next;
		// a 도형's 워터마크 go with its halves (#1252): one across the cut is cut there too, and what lies after the cut
		// belongs to the right half
		for (const child of watermarksOf(doc, s.id)) {
			const c = locateSegment(next, child.id);
			if (c.track.locked) continue;
			if (c.segment.at_us >= at) {
				next = updateSegment(next, c, ownedBy(c.segment, rightId));
				continue;
			}
			if (c.segment.at_us + c.segment.duration_us <= at) continue;
			const childRight = newId("seg");
			next = splitSegment(next, c, at, childRight, ctx);
			const r = locateSegment(next, childRight);
			next = updateSegment(next, r, ownedBy(r.segment, rightId));
		}
		return next;
	}
}

/** The 워터마크 put on 도형 `shapeId` (glossary 워터마크: `watermark_owner_id`). */
function watermarksOf(doc: VideoDocument, shapeId: string): Segment[] {
	return doc.tracks
		.flatMap((t) => t.segments)
		.filter((x) => x.props.watermark_owner_id === shapeId);
}

function ownedBy(segment: Segment, shapeId: string): Segment {
	return {
		...segment,
		props: { ...segment.props, watermark_owner_id: shapeId },
	};
}

/** `segment.split` of one segment at timeline time `at` (strictly inside it): the right half gets `rightId`. */
function splitSegment(
	doc: VideoDocument,
	loc: SegmentLocation,
	at: number,
	rightId: string,
	ctx: CommandContext,
): VideoDocument {
	const s = loc.segment;
	const offset = at - s.at_us;
	const touched = ["duration_us", ...(s.source ? ["source"] : [])];
	const left = markEdited(
		{
			...without(sliceSegmentTime(s, 0, offset), "anchors"),
			...(s.anchors?.start ? { anchors: { start: s.anchors.start } } : {}),
			props: halfProps(s.props, "out"),
		},
		ctx.actor,
		touched,
	);
	const right = markEdited(
		{
			...without(sliceSegmentTime(s, offset, s.duration_us), "anchors"),
			id: rightId,
			at_us: at,
			...(s.anchors?.end ? { anchors: { end: s.anchors.end } } : {}),
			props: halfProps(s.props, "in"),
		},
		ctx.actor,
		["at_us", ...touched],
	);
	const next = updateSegment(doc, loc, left);
	return insertSegments(next, loc.trackIndex, [right]);
}
