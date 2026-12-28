// The music stage made CapCut식 (#1144), the command side: what the screen sends and the pure rules it draws with.
// Volume typed in dB and the volume line, and the fade sliders and handles, are one segment.set_audio each through
// the real command runner; the 오디오 tool's library rows and stars are pure rules (the list itself is the daemon's
// `GET /api/library/audio`, apps/server/test/library-models.test.ts). The screen side is music-stage.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { VOLUME_MAX } from "@fishcut/core/kinds";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	fadeCommand,
	fadeLimit,
	setValue,
	volumeLevel,
	volumeLineCommand,
} from "../src/features/edit/index.ts";
import {
	dbToVolume,
	VOLUME_DB_MAX,
	VOLUME_DB_MIN,
	volumeToDb,
} from "../src/features/edit/lib/audio.ts";
import type { LibraryListing } from "../src/shared/api/daemon.ts";
import {
	libraryRows,
	parseFavorites,
} from "../src/widgets/library-sounds/lib/rows.ts";

const sound = (
	id: string,
	kind: "bgm" | "sfx",
	name: string,
	extra: Partial<LibraryListing> = {},
): LibraryListing => ({
	id,
	kind,
	name,
	artist: "",
	duration_us: 1_000_000,
	use_for: [],
	tier: "",
	available: true,
	...extra,
});

const sounds = [
	sound("bgm_001", "bgm", "Morning Walk", {
		artist: "Kevin",
		use_for: ["calm"],
	}),
	sound("sfx_001", "sfx", "뽁"),
	sound("bgm_002", "bgm", "Upbeat Run", { use_for: ["upbeat"] }),
	sound("sfx_002", "sfx", "휙(만화적)", { available: false }),
];

describe("library rows", () => {
	test("음악 lists the BGM, 효과음 the sound effects, in index order", () => {
		expect(libraryRows(sounds, "music", [], "").map((s) => s.id)).toEqual([
			"bgm_001",
			"bgm_002",
		]);
		expect(libraryRows(sounds, "sfx", [], "").map((s) => s.id)).toEqual([
			"sfx_001",
			"sfx_002",
		]);
	});

	test("the search matches name, artist, id and use, ignoring case", () => {
		const ids = (q: string) =>
			libraryRows(sounds, "music", [], q).map((s) => s.id);
		expect(ids("walk")).toEqual(["bgm_001"]);
		expect(ids("kevin")).toEqual(["bgm_001"]);
		expect(ids("UPBEAT")).toEqual(["bgm_002"]);
		expect(ids("bgm_00")).toEqual(["bgm_001", "bgm_002"]);
		expect(libraryRows(sounds, "sfx", [], "휙").map((s) => s.id)).toEqual([
			"sfx_002",
		]);
	});

	test("즐겨찾기 lists the starred sounds of both kinds; stored stars read safely", () => {
		expect(
			libraryRows(sounds, "favorites", ["sfx_001", "bgm_002"], "").map(
				(s) => s.id,
			),
		).toEqual(["sfx_001", "bgm_002"]);
		expect(parseFavorites('["a",1,"b"]')).toEqual(["a", "b"]);
		expect(parseFavorites("{")).toEqual([]);
		expect(parseFavorites(null)).toEqual([]);
	});
});

describe("volume in dB", () => {
	test("factor 1 is 0 dB, half is about -6 dB, silence is the bottom of the scale", () => {
		expect(volumeToDb(1)).toBe(0);
		expect(volumeToDb(0.5)).toBe(-6);
		expect(volumeToDb(0)).toBe(VOLUME_DB_MIN);
		expect(volumeToDb(4)).toBe(VOLUME_DB_MAX);
	});

	test("typed dB goes back to the stored factor, clamped to the document's range", () => {
		expect(dbToVolume(0)).toBe(1);
		expect(dbToVolume(-6)).toBeCloseTo(0.501187, 6);
		expect(dbToVolume(VOLUME_DB_MIN)).toBe(0);
		expect(dbToVolume(-100)).toBe(0);
		expect(dbToVolume(40)).toBe(VOLUME_MAX);
		expect(volumeToDb(dbToVolume(-6))).toBe(-6);
		expect(dbToVolume(Number.NaN)).toBe(0);
	});
});

const runner = new CommandRunner(kinds, createDefaultCommands());

function run(doc: VideoDocument, c: unknown) {
	const r = runner.apply(doc, c as never, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r));
	return r.doc;
}

const voice = (doc: VideoDocument) => {
	const s = doc.tracks
		.flatMap((t) => t.segments)
		.find((x) => x.id === "seg_voice");
	if (!s) throw new Error("seg_voice");
	return s;
};

describe("volume commands", () => {
	// covers(command): audio-volume-db
	test("-6 dB typed is one segment.set_audio of the factor; the volume line sets it from its height", () => {
		const doc = sampleDocument();
		const typed = run(
			doc,
			setValue(doc, voice(doc), "volume", dbToVolume(-6), 0),
		);
		expect(voice(typed).props.volume).toBeCloseTo(0.501187, 6);
		expect(volumeToDb(Number(voice(typed).props.volume))).toBe(-6);
		// the line at 0 dB's height sets 0 dB; at the top the document's largest volume; at the bottom silence
		const line = (level: number) =>
			voice(run(typed, volumeLineCommand(voice(typed), level))).props.volume;
		expect(line(volumeLevel(1))).toBe(1);
		expect(line(1)).toBeCloseTo(3.981072, 5);
		expect(line(0)).toBe(0);
		expect(line(-1)).toBe(0);
	});
});

describe("fade commands", () => {
	// covers(command): audio-fade-handles
	test("a fade is one segment.set_audio, on the frame grid, never longer than the clip less the other fade", () => {
		const doc = sampleDocument();
		const s = voice(doc);
		expect(fadeLimit(s, "in")).toBe(4_000_000 - 200_000);
		const d1 = run(doc, fadeCommand(doc, s, "in", 2_000_000));
		expect(voice(d1).props.fade_in_us).toBe(2_000_000);
		// a handle dragged past the end stops at the limit, before zero at zero
		const d2 = run(d1, fadeCommand(d1, voice(d1), "out", 9_000_000));
		expect(voice(d2).props.fade_out_us).toBe(2_000_000);
		const d3 = run(d2, fadeCommand(d2, voice(d2), "in", -5));
		expect(voice(d3).props.fade_in_us).toBe(0);
		// off-grid times land on a frame start (the sample is 30 fps)
		const d4 = run(d3, fadeCommand(d3, voice(d3), "in", 1_010_000));
		expect(voice(d4).props.fade_in_us).toBe(1_000_000);
	});
});
