// 효과음 음량 정하기, the daemon job `audio.sfx_level` (#2362), on synthetic sound through the real worker: the report
// writes nothing, `apply` writes the volumes as ONE history entry that one undo takes back, a document that changed
// while the worker measured (or since the base the caller read) is refused with `revision_changed` and left alone,
// and the checks at the start. The measuring and the two rules are tested in packages/core/planner/sfx-level.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	hashDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { JobQueue } from "../src/jobs.ts";
import { ProjectRegistry } from "../src/projects.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join("/tmp", "fc-sl."));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const kinds = createDefaultKinds();
const SHA = "0".repeat(64);

/** A stereo 1 kHz tone: `amp` linear, `seconds` long. */
function tone(dir: string, name: string, amp: number, seconds: number) {
	const gen = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`aevalsrc=${amp}*sin(2*PI*1000*t):s=48000:d=${seconds}:c=stereo`,
		"-c:a",
		"pcm_f32le",
		join(dir, `${name}.wav`),
	]);
	expect(gen.exitCode).toBe(0);
}

/** A voice, a 1 s pop and a 50 ms loud click, all at volume 1; the click and the pop on the effects track. */
function project(): { dir: string; doc: VideoDocument } {
	const dir = join(temp(), "project");
	mkdirSync(dir);
	tone(dir, "voice", 0.7, 3);
	tone(dir, "pop", 0.03, 1);
	tone(dir, "click", 0.79, 0.05);
	const asset = (id: string, seconds: number) =>
		createAsset(kinds, {
			id,
			kind: "audio",
			name: id,
			source: { root: "project", path: `${id}.wav`, sha256: SHA },
			props: { duration_us: Math.round(seconds * 1e6) },
		});
	const seg = (id: string, asset_id: string, at: number, seconds: number) =>
		createSegment(kinds, {
			id,
			kind: "audio",
			asset_id,
			at_us: at,
			duration_us: Math.round(seconds * 1e6),
			props: { volume: 1 },
		});
	const doc: VideoDocument = {
		...createDocument({ name: "sfx-level" }),
		assets: [asset("voice", 3), asset("pop", 1), asset("click", 0.05)],
		tracks: [
			createTrack({
				id: "trk_narration",
				type: "audio",
				segments: [seg("seg_voice", "voice", 0, 3)],
			}),
			createTrack({
				id: "trk_sfx",
				type: "audio",
				segments: [
					seg("seg_pop", "pop", 500_000, 1),
					seg("seg_click", "click", 2_000_000, 0.05),
				],
			}),
		],
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return { dir, doc };
}

function open() {
	const { dir } = project();
	const registry = new ProjectRegistry(
		new CommandRunner(kinds, createDefaultCommands()),
	);
	const opened = registry.open(dir).project;
	const dataDir = join(temp(), "data");
	mkdirSync(dataDir);
	const queue = new JobQueue(dataDir, () => {});
	const submit = (params: Record<string, unknown>) =>
		queue.submit(opened, "audio.sfx_level", params as never, (id) =>
			registry.get(id),
		);
	return {
		dir,
		opened,
		queue,
		submit,
		close: () => {
			queue.stop();
			registry.closeAll();
		},
	};
}

const volumeOf = (doc: VideoDocument, id: string) =>
	doc.tracks.flatMap((t) => t.segments).find((s) => s.id === id)?.props.volume;

describe("job audio.sfx_level", () => {
	test("the report reads the levels and writes nothing", async () => {
		const t = open();
		try {
			const before = {
				hash: hashDocument(t.opened.doc),
				revision: t.opened.revision,
				document: readFileSync(t.opened.documentPath, "utf8"),
				files: readdirSync(t.dir).sort(),
				undo: t.opened.history.entries.length,
			};
			const done = await t.queue.wait(t.submit({}).id, 60_000);
			expect(done.error).toBeNull();
			expect(done.status).toBe("done");
			const r = done.result as unknown as {
				voice_reference_lufs: number;
				base_revision: string;
				levels: {
					segment_id: string;
					volume: number;
					clamped_by_ceiling: boolean;
					name?: string;
				}[];
				applied?: unknown;
			};
			expect(r.applied).toBeUndefined();
			expect(r.base_revision).toBe(t.opened.baseRevision);
			// the voice is a -3 dBFS tone on two channels: about -6 LUFS, so the pop (-30 dBFS) is raised a lot and the
			// click, short and loud, is held by the -4 dBFS ceiling
			expect(r.voice_reference_lufs).toBeGreaterThan(-8);
			const pop = r.levels.find((l) => l.segment_id === "seg_pop");
			const click = r.levels.find((l) => l.segment_id === "seg_click");
			expect(pop?.name).toBe("pop");
			expect(pop?.clamped_by_ceiling).toBe(false);
			expect(click?.clamped_by_ceiling).toBe(true);
			// the click's volume puts its peak (0.79 = -2.05 dBFS) at -4 dBFS: 10^(-1.95/20)
			expect(click?.volume).toBeCloseTo(10 ** (-1.95 / 20), 2);
			expect(hashDocument(t.opened.doc)).toBe(before.hash);
			expect(t.opened.revision).toBe(before.revision);
			expect(t.opened.history.entries.length).toBe(before.undo);
			expect(readFileSync(t.opened.documentPath, "utf8")).toBe(before.document);
			expect(readdirSync(t.dir).sort()).toEqual(before.files);
		} finally {
			t.close();
		}
	}, 90_000);

	test("apply writes the volumes as one history entry that one undo takes back", async () => {
		const t = open();
		try {
			const report = await t.queue.wait(t.submit({}).id, 60_000);
			const levels = (
				report.result as unknown as {
					levels: { segment_id: string; volume: number }[];
				}
			).levels;
			const entries = t.opened.history.entries.length;
			const done = await t.queue.wait(
				t.submit({ apply: true, base_revision: t.opened.baseRevision }).id,
				60_000,
			);
			expect(done.error).toBeNull();
			expect(done.status).toBe("done");
			const applied = (
				done.result as unknown as {
					applied: { changed: number; entry: string };
				}
			).applied;
			expect(applied.changed).toBe(2);
			// the same volumes as the report said, written in one entry
			for (const l of levels)
				expect(volumeOf(t.opened.doc, l.segment_id)).toBe(l.volume);
			expect(t.opened.history.entries.length).toBe(entries + 1);
			const top = t.opened.history.entries.at(-1);
			expect(top?.id).toBe(applied.entry);
			expect(top?.label).toBe("효과음 음량 정하기");
			expect(top?.commands).toEqual(["segment.set_audio", "segment.set_audio"]);
			// the narration is not an effect: its volume is untouched
			expect(volumeOf(t.opened.doc, "seg_voice")).toBe(1);
			t.opened.undo();
			expect(volumeOf(t.opened.doc, "seg_pop")).toBe(1);
			expect(volumeOf(t.opened.doc, "seg_click")).toBe(1);
			// the volumes stand: measured again, nothing is left to write and no entry is made
			t.opened.redo();
			const again = await t.queue.wait(t.submit({ apply: true }).id, 60_000);
			expect(
				(again.result as unknown as { applied: { changed: number } }).applied
					.changed,
			).toBe(0);
		} finally {
			t.close();
		}
	}, 120_000);

	test("an edit made while the worker measured ends the job with revision_changed and writes nothing", async () => {
		const t = open();
		try {
			const job = t.submit({ apply: true });
			// the worker has been asked and has not answered: the document moves on
			const edit = t.opened.apply({
				commands: {
					type: "segment.set_audio",
					params: { segment_id: "seg_voice", props: { volume: 0.9 } },
				},
				actor: "human",
				label: "voice",
			});
			expect(edit.ok).toBe(true);
			const done = await t.queue.wait(job.id, 60_000);
			expect(done.status).toBe("failed");
			expect(done.failure?.code).toBe("revision_changed");
			expect(volumeOf(t.opened.doc, "seg_pop")).toBe(1);
			expect(volumeOf(t.opened.doc, "seg_click")).toBe(1);
		} finally {
			t.close();
		}
	}, 90_000);

	test("a base revision the project has left is refused at the start, and the other starts are checked", () => {
		const t = open();
		try {
			expect(() =>
				t.submit({ apply: true, base_revision: "00000000#9" }),
			).toThrow(/not at base/);
			expect(() => t.submit({ segment_ids: ["seg_voice"] })).toThrow(
				/not a sound effect/,
			);
			expect(() => t.submit({ segment_ids: ["nope"] })).toThrow(
				/does not exist/,
			);
			expect(() => t.submit({ apply: "yes" })).toThrow(/true or false/);
			expect(() => t.submit({ out: "x" })).toThrow(/unknown param/);
		} finally {
			t.close();
		}
	});

	test("segment_ids limits the levels to those effects", async () => {
		const t = open();
		try {
			const done = await t.queue.wait(
				t.submit({ segment_ids: ["seg_pop"] }).id,
				60_000,
			);
			const levels = (
				done.result as unknown as { levels: { segment_id: string }[] }
			).levels;
			expect(levels.map((l) => l.segment_id)).toEqual(["seg_pop"]);
		} finally {
			t.close();
		}
	}, 90_000);
});
