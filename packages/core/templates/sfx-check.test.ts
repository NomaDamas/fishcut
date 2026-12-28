import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import { createDocument } from "../document/build.ts";
import type { VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { HOOK_SPAN_US } from "./audio-mix.ts";
import { checkStyle, findFrame, findStyle, STYLES } from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());

function apply(doc: VideoDocument, command: Command): VideoDocument {
	const r = runner.apply(doc, command, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

function started(frame = "letterbox", style = "dev-demo"): VideoDocument {
	return apply(createDocument({ name: "t" }), {
		type: "frame.apply",
		params: { frame, style },
	});
}

function sound(id: string, durationUs = 400_000) {
	return {
		id: `asset_${id}`,
		kind: "audio",
		source: { root: "project", path: `${id}.wav`, sha256: "0".repeat(64) },
		props: { duration_us: durationUs },
	};
}

/** A sound put on a named track (`segment.add`), the way an agent places one on the frame's sfx track. */
function withSound(
	doc: VideoDocument,
	trackId: string,
	atUs: number,
	durationUs = 400_000,
): VideoDocument {
	const id = `${trackId}_${atUs}`;
	return apply(doc, {
		type: "segment.add",
		params: {
			track_id: trackId,
			id: `seg_${id}`,
			at_us: atUs,
			duration_us: durationUs,
			asset: sound(id, durationUs),
		},
	});
}

/** A sound put the way the editor's sound tab puts one: `segment.insert` to "audio", never a frame's own track. */
function withEditorSound(doc: VideoDocument, atUs: number): VideoDocument {
	return apply(doc, {
		type: "segment.insert",
		params: {
			asset: sound(`editor_${atUs}`),
			id: `seg_editor_${atUs}`,
			to: "audio",
			at_us: atUs,
		},
	});
}

function trackOfSegment(doc: VideoDocument, segmentId: string) {
	const track = doc.tracks.find((t) =>
		t.segments.some((s) => s.id === segmentId),
	);
	if (!track) throw new Error(`segment ${segmentId} is on no track`);
	return track;
}

function sfxCheck(doc: VideoDocument, frame = "letterbox", style = "dev-demo") {
	const s = findStyle(style);
	const f = findFrame(frame);
	if (!s || !f) throw new Error("templates missing");
	return checkStyle(doc, s, f).checks.find((c) => c.id === "sfx");
}

describe("효과음 하한 (#1673)", () => {
	// e8d8e9d9e (#1673): the hook only counts audible effects; the editor's extra tracks follow the same rule.
	test("placement method, track role, mute and the hook boundary determine whether a sound counts", () => {
		for (const trackId of ["trk_bgm", "trk_sfx", "editor"]) {
			for (const time of [
				0,
				1,
				HOOK_SPAN_US - 1,
				HOOK_SPAN_US,
				HOOK_SPAN_US + 1,
			]) {
				const doc =
					trackId === "editor"
						? withEditorSound(started(), time)
						: withSound(started(), trackId, time);
				const id =
					trackId === "editor"
						? trackOfSegment(doc, `seg_editor_${time}`).id
						: trackId;
				for (const muted of [false, true]) {
					const after = apply(doc, {
						type: "track.set",
						params: { track_id: id, muted },
					});
					expect(
						sfxCheck(after)?.ok,
						JSON.stringify({ trackId, time, muted }),
					).toBe(trackId !== "trk_bgm" && !muted && time < HOOK_SPAN_US);
				}
			}
		}
	});
	test("no sound at all fails as a warning", () => {
		const c = sfxCheck(started());
		expect(c?.ok).toBe(false);
		expect(c?.level).toBe("warn");
		expect(c?.value).toBe("효과음 없음");
	});

	test("a sound that starts at the end of the hook span fails", () => {
		const c = sfxCheck(withSound(started(), "trk_sfx", HOOK_SPAN_US));
		expect(c?.ok).toBe(false);
		expect(c?.value).toBe("효과음 1개, 훅 구간 안 0개");
	});

	test("a sound that starts inside the hook span passes", () => {
		const c = sfxCheck(withSound(started(), "trk_sfx", HOOK_SPAN_US - 1));
		expect(c?.ok).toBe(true);
		expect(c?.value).toBe("효과음 1개, 훅 구간 안 1개");
	});

	test("a sound on the frame's music track does not count", () => {
		const c = sfxCheck(withSound(started(), "trk_bgm", 0));
		expect(c?.ok).toBe(false);
		expect(c?.value).toBe("효과음 없음");
	});

	test("a sound put from the editor is counted: it goes on an audio track that is not the frame's", () => {
		const doc = withEditorSound(started(), 500_000);
		const track = trackOfSegment(doc, "seg_editor_500000");
		const frame = findFrame("letterbox");
		// the reason the check cannot read the sfx track alone: `segment.insert` never picks a frame's own track
		expect(frame?.tracks.some((t) => t.id === track.id)).toBe(false);
		expect(track.type).toBe("audio");
		const c = sfxCheck(doc);
		expect(c?.ok).toBe(true);
		expect(c?.value).toBe("효과음 1개, 훅 구간 안 1개");
	});

	test("sounds on the sfx track and outside the frame are counted together", () => {
		const doc = withEditorSound(
			withSound(started(), "trk_sfx", 5_000_000),
			6_000_000,
		);
		const c = sfxCheck(doc);
		expect(c?.ok).toBe(false);
		expect(c?.value).toBe("효과음 2개, 훅 구간 안 0개");
	});

	test("a muted track is not heard, so its sounds do not count", () => {
		const doc = withEditorSound(started(), 500_000);
		const track = trackOfSegment(doc, "seg_editor_500000");
		const muted = apply(doc, {
			type: "track.set",
			params: { track_id: track.id, muted: true },
		});
		expect(sfxCheck(muted)?.value).toBe("효과음 없음");
		const sfxMuted = apply(withSound(started(), "trk_sfx", 0), {
			type: "track.set",
			params: { track_id: "trk_sfx", muted: true },
		});
		expect(sfxCheck(sfxMuted)?.ok).toBe(false);
	});

	test("a style whose sound is in the footage (audio.sfx optional) is not judged; only tap-skit says so", () => {
		const doc = started("fullscreen-top-text", "tap-skit");
		// the frame has an sfx track, so without the style's word the floor would be judged
		expect(
			findFrame("fullscreen-top-text")?.tracks.some((t) => t.role === "sfx"),
		).toBe(true);
		expect(sfxCheck(doc, "fullscreen-top-text", "tap-skit")).toBeUndefined();
		expect(
			STYLES.filter((s) => s.audio.sfx === "optional").map((s) => s.id),
		).toEqual(["tap-skit"]);
	});

	test("the failing warning leaves a passing report passing", () => {
		// motion-graphics on product-stage judges the length, the sounds, the music and the timing: 15 s of screen under
		// 15 s of music passes every error, so the report shows what the sfx warning alone does to it
		let doc = started("product-stage", "motion-graphics");
		doc = apply(doc, {
			type: "segment.add",
			params: {
				track_id: "trk_screen",
				id: "seg_screen",
				at_us: 0,
				duration_us: 15_000_000,
				asset: {
					id: "asset_screen",
					kind: "placeholder",
					props: { for_kind: "video" },
					provenance: { provider: "import", recipe_hash: "d".repeat(64) },
				},
			},
		});
		doc = withSound(doc, "trk_bgm", 0, 15_000_000);
		const style = findStyle("motion-graphics");
		const frame = findFrame("product-stage");
		if (!style || !frame) throw new Error("templates missing");
		const silent = checkStyle(doc, style, frame);
		expect(silent.checks.filter((c) => !c.ok).map((c) => c.id)).toEqual([
			"sfx",
		]);
		expect(silent.ok).toBe(true);
		const withHookSound = checkStyle(
			withSound(doc, "trk_sfx", 200_000),
			style,
			frame,
		);
		expect(withHookSound.checks.filter((c) => !c.ok)).toEqual([]);
		expect(withHookSound.ok).toBe(true);
	});
});
