import { expect, test } from "bun:test";
import {
	DOCUMENT_ID,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import {
	apply,
	kinds,
	letterboxDoc,
	SCRIPT,
	seg,
} from "../test/fixtures/letterbox-document.ts";

function build(doc: VideoDocument, lines?: string[]) {
	return apply(doc, {
		type: "subtitles.build",
		params: {
			frame: "letterbox",
			style: "dev-demo",
			...(lines ? { lines } : {}),
		},
	});
}

function occupiedSuffix(preferred: string, compact: string, number: number) {
	const ordinary = `${preferred}.${number}`;
	return ordinary.length <= 128 ? ordinary : `${compact}.${number}`;
}

// #1811, a0589fa49. Partial rebuild reserves retained IDs even when a kept caption borrows a rebuilt line's ID or asset.
test("partial subtitle rebuilds reserve retained captions and shared text assets independently", () => {
	for (const lineId of [
		"line_with_underscores",
		"caption.2:one",
		"l".repeat(116),
	]) {
		const lines = SCRIPT.map((line, i) =>
			i === 0 ? { ...line, id: lineId } : line,
		);
		const base = build(
			apply(letterboxDoc(), { type: "script.set", params: { lines } }),
		);
		const original = seg(base, `seg_sub_${lineId}_1`);
		const originalAsset = base.assets.find((a) => a.id === original.asset_id);
		if (!originalAsset) throw Error("fixture has no caption asset");
		for (const ownerId of ["l2", "l3"]) {
			const owner = seg(base, `seg_sub_${ownerId}_1`);
			for (const collision of [0, 1, 2, 3]) {
				const takeSegmentId = (collision & 1) !== 0,
					shareAsset = (collision & 2) !== 0;
				const kept = {
					...owner,
					id: takeSegmentId ? original.id : owner.id,
					asset_id: shareAsset ? original.asset_id : owner.asset_id,
				};
				for (const occupied of [0, 8]) {
					const otherIds = Array.from(
						{ length: occupied },
						(_, i) => i + 2,
					).flatMap((n) => [
						occupiedSuffix(original.id, `sub:${lineId}_1`, n),
						occupiedSuffix(original.asset_id, `suba:${lineId}_1`, n),
					]);
					const before = {
						...base,
						tracks: base.tracks.map((t) =>
							t.id === "trk_subtitle"
								? {
										...t,
										segments: t.segments
											.filter((s) => !(takeSegmentId && s.id === original.id))
											.map((s) => (s.id === owner.id ? kept : s)),
									}
								: t,
						),
						assets: [
							...base.assets
								.filter(
									(a) =>
										!(
											takeSegmentId &&
											!shareAsset &&
											a.id === original.asset_id
										),
								)
								.map((a) =>
									a.id === kept.asset_id
										? { ...a, props: { ...a.props, text: "손으로 고친 자막" } }
										: a,
								),
							...otherIds.map((id) => ({ ...originalAsset, id })),
						],
					};
					expect(validateDocument(before, kinds)).toEqual([]);
					const rebuilt = build(before, [lineId]);
					expect(validateDocument(rebuilt, kinds)).toEqual([]);
					expect(seg(rebuilt, kept.id)).toEqual(kept);
					expect(
						rebuilt.assets.find((a) => a.id === kept.asset_id)?.props.text,
					).toBe("손으로 고친 자막");
					const fresh = rebuilt.tracks
						.flatMap((t) => t.segments)
						.find(
							(s) =>
								s.anchors?.start?.word_id === original.anchors?.start?.word_id,
						);
					if (!fresh) throw Error("rebuilt caption lost its first word");
					expect(fresh.anchors).toEqual(original.anchors);
					expect(
						rebuilt.assets.find((a) => a.id === fresh.asset_id)?.props.text,
					).toBe(originalAsset.props.text);
					expect(fresh.id === original.id).toBe(!takeSegmentId);
					expect(fresh.asset_id === original.asset_id).toBe(!shareAsset);
					expect(otherIds).not.toContain(fresh.id);
					expect(otherIds).not.toContain(fresh.asset_id);
					expect(fresh.id).toMatch(DOCUMENT_ID);
					expect(fresh.asset_id).toMatch(DOCUMENT_ID);
					const loose = apply(rebuilt, {
						type: "segment.set_anchors",
						params: { segment_id: fresh.id, start: null, end: null },
					});
					const again = build(loose, [lineId]);
					expect(again.tracks).toEqual(rebuilt.tracks);
					expect(again.assets).toEqual(rebuilt.assets);
				}
			}
		}
	}
});
