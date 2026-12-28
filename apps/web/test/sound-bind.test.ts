// 효과음 묶기 from the screen (#1626), the command side: the 효과음 category's + and the online 효과음 search send
// `segment.insert {bind: true}` for sounds only; the music category and other inserts do not. Through the real
// command runner the bound sound takes a word near its start.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import { insertFiles } from "../src/features/edit/index.ts";
import type { ImportAnswer } from "../src/shared/api/daemon.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const SHA = "d".repeat(64);

const file = (kind: "audio" | "video", duration: number): ImportAnswer => ({
	path: `/tmp/${kind}`,
	kind,
	asset: {
		kind,
		source: { root: "project", path: `media/${kind}.bin`, sha256: SHA },
		props:
			kind === "audio"
				? { duration_us: duration }
				: { duration_us: duration, width: 1920, height: 1080 },
	},
	default_duration_us: duration,
});

describe("효과음 묶기 from the screen", () => {
	test("bind goes on the sound inserts only, and only when asked", () => {
		const doc = sampleDocument();
		const asked = insertFiles(
			doc,
			[file("audio", 300_000), file("video", 1_000_000)],
			850_000,
			false,
			{ bind: true },
		);
		const params = asked.commands.map((c) => c.params as { bind?: boolean });
		expect(params[0]?.bind).toBe(true);
		expect(params[1]?.bind).toBeUndefined();
		const plain = insertFiles(doc, [file("audio", 300_000)], 850_000);
		const first = plain.commands.map((c) => c.params as { bind?: boolean })[0];
		expect(first).toBeDefined();
		expect(first?.bind).toBeUndefined();
	});

	test("through the runner the sound takes the word starting near it", () => {
		// words w_1 0-0.9 s and w_2 0.9-1.5 s; no clip starts within 250 ms of 0.85 s
		const doc = sampleDocument();
		const { commands, segmentIds } = insertFiles(
			doc,
			[file("audio", 300_000)],
			850_000,
			false,
			{ bind: true },
		);
		const r = runner.apply(doc, commands, { actor: "human" });
		expect(r.ok).toBe(true);
		const placed = r.doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === segmentIds[0]);
		// the screen snaps the time to a frame; the binding keeps where it landed
		const at = placed?.at_us ?? -1;
		expect(Math.abs(at - 850_000)).toBeLessThan(40_000);
		expect(placed?.anchors).toEqual({
			start: { word_id: "w_2", edge: "start", offset_us: at - 900_000 },
		});
	});
});
