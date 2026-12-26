// References and their analysis through the real daemon and CLI (#904; command side of AC-5). A generated 3-second
// video (black, white, grey: 편집점 at 1 s and 2 s) goes in as a reference: it is an asset that sits on no track,
// so the timeline and the export stay as they were. `reference analyze` with the fake provider
// (FISHCUT_PROVIDER_MODULES) leaves 편집점 and 전사 notes on the reference's own time in one system entry; a
// second run replaces them and keeps the note a person left; one undo takes a run back. The real local provider
// (analyze_ref.cuts through uv) finds the same two 편집점 without a transcript.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { onPath } from "@fishcut/core/providers";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-reference.ts");
let root: string;
let daemon: RunningDaemon;
let project: string;
let video: string;
let refId = "";

beforeAll(async () => {
	root = tempDir("fc-reference.");
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
	project = join(root, "short");
	video = join(root, "ref.mp4");
	await makeReferenceFixture(video);
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (): Node =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
const FAKE_PARAMS = JSON.stringify({ model: "fake-reference-model" });

describe("references from the CLI", () => {
	// covers(command): reference-add
	test("reference add puts the video in as a reference asset: no track, no segment, one undo entry", async () => {
		expect((await run(["create", project, "--name", "ref"])).code).toBe(0);
		const before = readDoc();
		const added = await run(["reference", "add", video]);
		expect(added.code, added.stderr).toBe(0);
		refId = added.json.reference_id;
		const doc = readDoc();
		const asset = doc.assets.find((m: Node) => m.id === refId);
		expect(asset).toMatchObject({
			kind: "reference",
			name: "ref.mp4",
			source: { root: "project", path: "media/imported/ref.mp4" },
			props: { width: 180, height: 320, has_audio: true },
		});
		expect(Math.abs(asset.props.duration_us - 3_000_000)).toBeLessThan(50_000);
		expect(existsSync(join(project, asset.source.path))).toBe(true);
		expect(doc.tracks).toEqual(before.tracks);
		const shown = await run(["show"]);
		expect(shown.json.project.undo.at(-1).label).toBe("레퍼런스 넣기");
		const listed = await run(["reference", "list"]);
		expect(
			listed.json.references.map((m: Node) => [m.id, m.kind, m.notes]),
		).toEqual([[refId, "reference", 0]]);
		// a reference cannot be placed on a track
		const placed = await run([
			"apply",
			JSON.stringify([
				{ type: "track.add", params: { id: "trk_v", type: "visual" } },
				{
					type: "segment.add",
					params: {
						track_id: "trk_v",
						asset_id: refId,
						at_us: 0,
						duration_us: 1_000_000,
					},
				},
			]),
		]);
		expect(placed.code).toBe(1);
		expect(placed.json.error.code).toBe("batch_rejected");
	});

	// covers(command): reference-analyze
	test("reference analyze leaves 편집점 and 전사 notes on the reference's time; notes --reference reads them", async () => {
		const job = await run([
			"reference",
			"analyze",
			refId,
			"--params",
			FAKE_PARAMS,
			"--wait",
		]);
		expect(job.code, job.stderr).toBe(0);
		expect(job.json.job.status).toBe("done");
		expect(job.json.job.result).toMatchObject({
			reference_id: refId,
			cuts: 2,
			lines: 3,
			notes: 5,
			replaced: 0,
		});
		const listed = await run(["notes", "--reference", refId]);
		expect(listed.code, listed.stderr).toBe(0);
		expect(
			listed.json.notes.map((n: Node) => [n.at_us, n.text, n.author]),
		).toEqual([
			[100_000, "전사: 줄 1", "system"],
			[1_000_000, "편집점: 컷 2 시작, 앞 컷 1.00초", "system"],
			[1_100_000, "전사: 줄 2", "system"],
			[2_000_000, "편집점: 컷 3 시작, 앞 컷 1.00초", "system"],
			[2_100_000, "전사: 줄 3", "system"],
		]);
		for (const n of listed.json.notes) expect(n.reference_id).toBe(refId);
		// the timeline's notes are another list
		expect((await run(["notes"])).json.notes).toEqual([]);
		const shown = await run(["show"]);
		expect(shown.json.project.undo.at(-1)).toMatchObject({
			label: "레퍼런스 분석",
			actor: "system",
		});
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"list",
		]);
		expect(human.stdout).toContain(
			`${refId}    3.00s ref.mp4 (5 notes, 5 from analysis)`,
		);
	});

	test("a second run replaces the analysis notes, keeps a person's note, and one undo takes it back", async () => {
		const mine = await run([
			"notes",
			"add",
			"--reference",
			refId,
			"--at",
			"1.5",
			"--text",
			"여기서 효과음",
			"--actor",
			"human",
		]);
		expect(mine.code, mine.stderr).toBe(0);
		expect(mine.json.note).toMatchObject({
			at_us: 1_500_000,
			reference_id: refId,
			author: "human",
		});
		const first = readDoc().notes.filter((n: Node) => n.author === "system");
		const again = await run([
			"reference",
			"analyze",
			refId,
			"--params",
			FAKE_PARAMS,
			"--wait",
		]);
		expect(again.json.job.result).toMatchObject({ notes: 5, replaced: 5 });
		const notes = readDoc().notes;
		const system = notes.filter((n: Node) => n.author === "system");
		expect(system.map((n: Node) => n.text)).toEqual(
			first.map((n: Node) => n.text),
		);
		expect(
			system.some((n: Node) => first.some((f: Node) => f.id === n.id)),
		).toBe(false);
		expect(notes.filter((n: Node) => n.author === "human")).toHaveLength(1);
		const undone = await run(["undo"]);
		expect(undone.json.undone.map((e: Node) => e.label)).toEqual([
			"레퍼런스 분석",
		]);
		expect(
			readDoc()
				.notes.filter((n: Node) => n.author === "system")
				.map((n: Node) => n.id),
		).toEqual(first.map((n: Node) => n.id));
	});

	// covers(command): reference-span
	test("a span note on a reference is added with --end, changed with notes set, made a plain note and deleted, one undo entry each", async () => {
		const added = await run([
			"notes",
			"add",
			"--reference",
			refId,
			"--at",
			"0",
			"--end",
			"1.5",
			"--text",
			"첫 문장이 질문이라 멈춘다",
			"--actor",
			"human",
		]);
		expect(added.code, added.stderr).toBe(0);
		const span = added.json.note;
		expect(span).toMatchObject({
			at_us: 0,
			end_us: 1_500_000,
			reference_id: refId,
			author: "human",
			text: "첫 문장이 질문이라 멈춘다",
		});
		const label = async () => (await run(["show"])).json.project.undo.at(-1);
		expect(await label()).toMatchObject({
			label: "구간 노트 남기기",
			actor: "human",
		});
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"notes",
			"--reference",
			refId,
		]);
		expect(human.stdout).toContain(
			`${span.id} 0.00s-1.50s [open] 첫 문장이 질문이라 멈춘다`,
		);
		const set = await run([
			"notes",
			"set",
			span.id,
			"--end",
			"2",
			"--text",
			"질문 + 1초 편집점",
		]);
		expect(set.code, set.stderr).toBe(0);
		expect(set.json.note).toMatchObject({
			at_us: 0,
			end_us: 2_000_000,
			text: "질문 + 1초 편집점",
		});
		expect((await label()).label).toBe("노트 고치기");
		const past = await run(["notes", "set", span.id, "--end", "9"]);
		expect(past.code).toBe(1);
		expect(past.json.error.code).toBe("batch_rejected");
		const before = await run(["notes", "set", span.id, "--at", "2.5"]);
		expect(before.json.error.code).toBe("batch_rejected");
		expect((await run(["notes", "set", span.id])).json.error.code).toBe(
			"usage",
		);
		expect(
			(await run(["notes", "set", span.id, "--end", "x"])).json.error.code,
		).toBe("usage");
		const plain = await run(["notes", "set", span.id, "--end", "none"]);
		expect(plain.code, plain.stderr).toBe(0);
		expect(plain.json.note.end_us).toBeUndefined();
		expect((await run(["undo"])).code).toBe(0);
		const deleted = await run(["notes", "delete", span.id]);
		expect(deleted.code, deleted.stderr).toBe(0);
		expect(readDoc().notes.some((n: Node) => n.id === span.id)).toBe(false);
		expect((await run(["undo"])).code).toBe(0);
		expect(readDoc().notes.find((n: Node) => n.id === span.id)).toMatchObject({
			at_us: 0,
			end_us: 2_000_000,
			text: "질문 + 1초 편집점",
		});
	});

	// covers(command): reference-span-compare
	test("reference compare puts the span next to the same length of the timeline and changes nothing", async () => {
		const placed = await run([
			"apply",
			JSON.stringify([
				{ type: "track.add", params: { id: "trk_mine", type: "visual" } },
				{
					type: "segment.add",
					params: {
						track_id: "trk_mine",
						id: "mine_a",
						asset: { id: "txt_mine", kind: "text", props: { text: "내 훅" } },
						at_us: 0,
						duration_us: 4_000_000,
					},
				},
			]),
			"--actor",
			"human",
		]);
		expect(placed.code, placed.stderr).toBe(0);
		const span = readDoc().notes.find((n: Node) => n.end_us !== undefined);
		const revision = (await run(["show"])).json.project.revision;
		const c = await run(["reference", "compare", span.id]);
		expect(c.code, c.stderr).toBe(0);
		expect(c.json.compare.note).toMatchObject({
			id: span.id,
			text: "질문 + 1초 편집점",
		});
		expect(c.json.compare.reference).toMatchObject({
			id: refId,
			start_us: 0,
			end_us: 2_000_000,
		});
		expect(
			c.json.compare.reference.notes.map((n: Node) => [n.at_us, n.author]),
		).toEqual([
			[100_000, "system"],
			[1_000_000, "system"],
			[1_100_000, "system"],
			[1_500_000, "human"],
		]);
		expect(c.json.compare.timeline).toMatchObject({
			start_us: 0,
			end_us: 2_000_000,
			length_us: 4_000_000,
			notes: [],
			lines: [],
		});
		expect(c.json.compare.timeline.segments).toEqual([
			{
				id: "mine_a",
				track_id: "trk_mine",
				asset_id: "txt_mine",
				at_us: 0,
				duration_us: 4_000_000,
			},
		]);
		const later = await run(["reference", "compare", span.id, "--at", "3"]);
		expect([
			later.json.compare.timeline.start_us,
			later.json.compare.timeline.end_us,
		]).toEqual([3_000_000, 5_000_000]);
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"compare",
			span.id,
			"--at",
			"3",
		]);
		expect(human.code, human.stderr).toBe(0);
		expect(human.stdout).toContain("가설: 질문 + 1초 편집점");
		expect(human.stdout).toContain(`reference ${refId} 0.00s-2.00s`);
		expect(human.stdout).toContain(
			"timeline 3.00s-5.00s (timeline ends at 4.00s)",
		);
		expect(human.stdout).toContain("segment mine_a 0.00s-4.00s");
		const point = readDoc().notes.find(
			(n: Node) => n.reference_id === refId && n.end_us === undefined,
		);
		const notSpan = await run(["reference", "compare", point.id]);
		expect(notSpan.code).toBe(1);
		expect(notSpan.json.error.code).toBe("not_a_span");
		expect((await run(["reference", "compare", "nope"])).json.error.code).toBe(
			"not_found",
		);
		expect((await run(["reference", "compare"])).json.error.code).toBe("usage");
		expect((await run(["show"])).json.project.revision).toBe(revision);
	});

	test("bad requests are refused before any process starts", async () => {
		const wav = join(root, "tone.wav");
		const p = Bun.spawn([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"sine=duration=1",
			wav,
		]);
		await p.exited;
		const audio = await run(["reference", "add", wav]);
		expect(audio.code).toBe(1);
		expect(audio.json.error.code).toBe("unsupported_media");
		const missing = await run(["reference", "analyze", "nope"]);
		expect(missing.json.error.code).toBe("not_found");
		const text = await run([
			"apply",
			JSON.stringify({
				type: "asset.add",
				params: { id: "txt_a", kind: "text", props: { text: "a" } },
			}),
		]);
		expect(text.code, text.stderr).toBe(0);
		const notRef = await run(["reference", "analyze", "txt_a"]);
		expect(notRef.json.error.code).toBe("not_a_reference");
		const badLang = await run([
			"reference",
			"analyze",
			refId,
			"--params",
			JSON.stringify({ language: "fr" }),
		]);
		expect(badLang.json.error.code).toBe("bad_params");
		const badNote = await run([
			"notes",
			"add",
			"--reference",
			refId,
			"--at",
			"9",
			"--text",
			"끝 너머",
		]);
		expect(badNote.json.error.code).toBe("batch_rejected");
		expect((await run(["notes", "--reference", "nope"])).json.error.code).toBe(
			"not_found",
		);
	});

	// covers(command): reference-add
	test("reference add keeps the facts of a yt-dlp info file beside the video, as reference download does (#1441)", async () => {
		const dir = join(root, "with-info");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "download.mp4");
		copyFileSync(video, file);
		// plainly fake yt-dlp info: a cover whose title names the original song, the creator's own sound as the track
		writeFileSync(
			join(dir, "download.info.json"),
			JSON.stringify({
				title: "Fake Song - Fake Singer #fakesong\u001b[31m",
				description: "Fake first line\n\n#fake #tag",
				uploader: "fake_uploader",
				channel: "Fake Channel",
				upload_date: "20260101",
				track: "original sound",
				artist: "Fake Channel",
				webpage_url: "https://example.com/v/1",
			}),
		);
		const added = await run(["reference", "add", file]);
		expect(added.code, added.stderr).toBe(0);
		const asset = readDoc().assets.find(
			(m: Node) => m.id === added.json.reference_id,
		);
		expect(asset.props).toMatchObject({
			title: "Fake Song - Fake Singer #fakesong [31m",
			description: "Fake first line\n\n#fake #tag",
			uploader: "fake_uploader",
			channel: "Fake Channel",
			upload_date: "2026-01-01",
			source_url: "https://example.com/v/1",
		});
		// "original sound" is the creator's own audio, not a song tag
		expect(asset.props.music_track).toBeUndefined();
		expect(added.json.source_facts.title).toBe(asset.props.title);
		// a file without an info file gets no facts
		const plain = await run(["reference", "add", video]);
		expect(plain.json.source_facts).toBeUndefined();
	});

	test.skipIf(!(onPath("uv") && !ffmpegMissing()))(
		"the real local provider finds the same two 편집점 without a transcript",
		async () => {
			const job = await run([
				"reference",
				"analyze",
				refId,
				"--params",
				JSON.stringify({ transcript: false }),
				"--wait",
			]);
			expect(job.code, job.stderr).toBe(0);
			expect(job.json.job.result).toMatchObject({
				model: "scene-cuts-whisper",
				cuts: 2,
				lines: 0,
				transcript_source: null,
			});
			const cuts = (await run(["notes", "--reference", refId])).json.notes
				.filter((n: Node) => n.author === "system")
				.map((n: Node) => n.at_us);
			expect(cuts).toHaveLength(2);
			expect(Math.abs(cuts[0] - 1_000_000)).toBeLessThan(50_000);
			expect(Math.abs(cuts[1] - 2_000_000)).toBeLessThan(50_000);
		},
		120_000,
	);
});
