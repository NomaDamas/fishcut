// 복사 and 붙여넣기 carry a CapCut 조각's settings (#1319): the editor's clipboard keeps the `capcut` field and the
// `segment.paste` command puts it on the copy, so the CapCut codec can write the copy with its own ids.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	documentToDraft,
	draftToDocument,
} from "@fishcut/core/capcut/document";
import {
	readDraftFolder,
	writeDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import {
	SYNTHETIC_MEDIA,
	writeSyntheticDrafts,
} from "@fishcut/core/capcut/synthetic-drafts";
import type { CommandInput } from "@fishcut/core/commands";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { sourceTime } from "@fishcut/core/planner";
import { audioDocument } from "../../../packages/core/test/fixtures/audio-document.ts";
import { pasteCommand } from "../src/features/edit/lib/menu-commands.ts";
import { Clipboard } from "../src/features/edit/model/clipboard.ts";

// #1319, 827ba6d23. The editor clipboard carries native fields through repeated pastes of each supported source kind.
test("clipboard copies keep their native fields and round-trip with distinct segment identities", () => {
	const temp = mkdtempSync(join(tmpdir(), "web-clipboard-capcut-"));
	try {
		writeSyntheticDrafts(join(temp, "src"));
		const draft = readDraftFolder(join(temp, "src/synthetic-basic"));
		const { doc } = draftToDocument(draft, {
			media: (r) =>
				r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
					? { rel: "media/x", sha256: "a".repeat(64) }
					: undefined,
		});
		const runner = new CommandRunner(
			createDefaultKinds(),
			createDefaultCommands(),
		);
		for (const kind of ["video", "audio", "text"]) {
			const first = doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.kind === kind);
			if (!first?.capcut) throw Error(`missing native ${kind} segment`);
			const clipboard = new Clipboard();
			expect(clipboard.copySegment(doc, first.id)).toBe(true);
			const copy = clipboard.state.segment;
			if (!copy) throw Error("missing clipboard selection");
			expect(copy.capcut).toEqual(first.capcut);
			let current = doc;
			for (let count = 1; count <= 3; count++) {
				const id = `seg_pasted_${kind}_${count}`;
				const cmd = pasteCommand(copy, count * 5_000_000, undefined, id);
				const r = runner.apply(current, cmd as unknown as CommandInput, {
					actor: "human",
				});
				if (!r.ok) throw Error(JSON.stringify(r.errors));
				current = r.doc;
				const pasted = current.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === id);
				expect(pasted?.capcut).toEqual(first.capcut);
				const out = join(temp, `out-${kind}-${count}`);
				writeDraftFolder(
					documentToDraft(JSON.parse(JSON.stringify(current)), draft),
					out,
				);
				const text = readFileSync(join(out, draft.timelinePath), "utf8");
				const ids = [...text.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]);
				expect(new Set(ids).size).toBe(ids.length);
				expect(text).not.toContain("seg_pasted_");
				const native = JSON.parse(text) as {
					tracks: { segments: { id: string }[] }[];
				};
				const segments = native.tracks.flatMap((t) => t.segments);
				const original = doc.tracks.flatMap((t) => t.segments);
				expect(segments.length).toBe(original.length + count);
				expect(segments.some((s) => s.id === first.id)).toBe(true);
			}
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("copy and paste duplicate a split's source clock at a new timeline position", () => {
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	const original = audioDocument([
		{ id: "clip", at_us: 0, duration_us: 1_000_000 },
	]);
	const changed = runner.apply(
		original,
		[
			{
				type: "segment.set_source",
				params: {
					segment_id: "clip",
					in_us: 0,
					out_us: 100_000,
					duration_us: 1_000_000,
				},
			},
			{
				type: "segment.split",
				params: { segment_id: "clip", at_us: 333_333, new_id: "piece" },
			},
		],
		{ actor: "human" },
	);
	if (!changed.ok) throw Error(JSON.stringify(changed.errors));
	const clipboard = new Clipboard();
	expect(clipboard.copySegment(changed.doc, "piece")).toBe(true);
	const piece = clipboard.state.segment;
	if (!piece?.source_clock) throw Error("missing split clock");
	const cmd = pasteCommand(piece, 2_000_000, undefined, "duplicate");
	const pasted = runner.apply(changed.doc, cmd as CommandInput, {
		actor: "human",
	});
	if (!pasted.ok) throw Error(JSON.stringify(pasted.errors));
	const duplicate = pasted.doc.tracks[0]?.segments.find(
		(s) => s.id === "duplicate",
	);
	if (!duplicate) throw Error("missing pasted segment");
	expect(duplicate.source_clock).toEqual(piece.source_clock);
	for (const local of [0, 4, 1_000, 333_334]) {
		expect(sourceTime(duplicate, local)).toBe(
			Math.round((333_333 + local) / 10),
		);
	}
});
