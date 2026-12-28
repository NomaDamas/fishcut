// A probe can shorten an asset after a cut. Only the surviving slice has to fit the media.
import { expect, test } from "bun:test";
import { findSegment, type VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { sourceTime, sourceTimeExact } from "../planner/speed.ts";
import { audioDocument } from "../test/fixtures/audio-document.ts";
import { type Command, CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
function apply(doc: VideoDocument, commands: Command[]) {
	const r = runner.apply(doc, commands, { actor: "system" });
	if (!r.ok) throw Error(JSON.stringify(r.errors));
	return r.doc;
}
function clip(doc: VideoDocument) {
	const s = findSegment(doc, "a")?.segment;
	if (!s) throw Error("missing fixture clip");
	return s;
}
test("replacing a retained split with the same file preserves playback after a shorter probe", () => {
	const doc = apply(
		audioDocument([{ id: "a", at_us: 0, duration_us: 2000000 }]),
		[
			{
				type: "segment.set_source",
				params: {
					segment_id: "a",
					in_us: 0,
					out_us: 200000,
					duration_us: 2000000,
				},
			},
			{
				type: "segment.split",
				params: { segment_id: "a", at_us: 333333, new_id: "removed" },
			},
			{ type: "segment.delete", params: { segment_id: "removed" } },
			{
				type: "asset.refresh_props",
				params: { asset_id: "a-pcm", props: { duration_us: 33333 } },
			},
		],
	);
	const original = clip(doc);
	expect(original.source?.out_us).toBe(33333);
	expect(original.source_clock?.source.out_us).toBe(200000);
	expect(sourceTime(original, 455)).toBe(46);
	const asset = doc.assets.find((a) => a.id === original.asset_id);
	if (!asset?.source) throw Error("missing fixture source");
	const alias = {
		id: "other-id",
		kind: "audio",
		props: { duration_us: 33333 },
		source: { ...asset.source, path: "other.wav" },
	};
	const replace = (params: NonNullable<Command["params"]>) =>
		clip(
			apply(doc, [
				{ type: "asset.replace", params: { segment_id: "a", ...params } },
			]),
		);
	for (const relinked of [
		replace({ asset_id: original.asset_id }),
		replace({ asset: alias }),
	]) {
		expect(relinked.source_clock).toEqual(original.source_clock);
		expect(sourceTime(relinked, 455)).toBe(46);
		expect(sourceTimeExact(relinked, 455)).toBe(sourceTimeExact(original, 455));
	}
	const other = {
		...alias,
		source: { ...alias.source, sha256: "b".repeat(64) },
	};
	expect(replace({ asset: other }).source_clock).toBeUndefined();
	expect(
		replace({
			asset_id: original.asset_id,
			segment: { source: { in_us: 0, out_us: 30000 } },
		}).source_clock,
	).toBeUndefined();
	expect(
		replace({ asset_id: original.asset_id, segment: { duration_us: 300000 } })
			.source_clock,
	).toBeUndefined();
});
