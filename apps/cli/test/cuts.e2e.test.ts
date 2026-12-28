// Cut suggestions through the real daemon and CLI (#672; command side of AC-5). A 12 s voice take is imported as an
// audio segment; the fake transcription provider (FISHCUT_PROVIDER_MODULES, words from FISHCUT_FAKE_TRANSCRIPT)
// "hears" a lead of silence, a 음, a sentence said twice, a silence between, a repeat that differs in a number and a
// long tail. `cuts suggest` lists them and changes nothing; a repeat that differs in a number is only shown and
// `cuts apply` refuses it; the picked ones are cut as ONE history entry (the gaps close on the track); one `undo`
// brings back the document hash it started from.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashDocument, type VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-transcribe.ts");
const w = (text: string, from: number, to: number) => ({
	text,
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
const WORDS = [
	w("안녕하세요.", 1.6, 2.4),
	w("음", 2.5, 2.8),
	w("오늘은", 2.9, 3.4),
	w("날씨가", 3.4, 3.9),
	w("좋네요.", 3.9, 4.5),
	w("오늘은", 5.5, 6.0),
	w("날씨가", 6.0, 6.5),
	w("좋네요.", 6.5, 7.1),
	w("3개를", 7.6, 8.0),
	w("만들었어요.", 8.0, 8.4),
	w("4개를", 8.9, 9.3),
	w("만들었어요.", 9.3, 9.7),
];
const PARAMS = JSON.stringify({ model: "fake-transcribe-model" });

let root: string;
let daemon: RunningDaemon;
let project: string;
let jobId = "";

beforeAll(async () => {
	root = tempDir("fc-cuts.");
	const transcript = join(root, "words.json");
	writeFileSync(transcript, JSON.stringify(WORDS));
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKE,
		FISHCUT_FAKE_TRANSCRIPT: transcript,
	});
	project = join(root, "take");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const readDoc = (): VideoDocument =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
const kept = (doc: VideoDocument) =>
	doc.tracks
		.flatMap((t) => t.segments)
		.filter((s) => s.kind === "audio")
		.sort((a, b) => a.at_us - b.at_us);

describe("cut suggestions from the CLI", () => {
	// covers(command): cuts-suggest
	test("cuts suggest lists silence, a 음, a retake and a repeat that is only shown; the document does not change", async () => {
		const created = await run(["create", project, "--name", "take"]);
		expect(created.code, created.stderr + created.stdout).toBe(0);
		const wav = join(root, "take.wav");
		const made = Bun.spawnSync([
			FFMPEG,
			"-nostdin",
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=300:duration=12",
			"-ar",
			"24000",
			wav,
		]);
		expect(made.exitCode).toBe(0);
		const shown = await run(["show"]);
		const projectId = shown.json.project.id as string;
		const imported = await fetch(
			`${daemon.url}/api/projects/${projectId}/import?name=take.wav`,
			{
				method: "POST",
				body: Bun.file(wav),
				headers: {
					authorization: `Bearer ${daemon.token}`,
					"content-type": "application/octet-stream",
				},
			},
		).then(
			(r) =>
				r.json() as Promise<{ ok: boolean; asset: Record<string, unknown> }>,
		);
		expect(imported.ok).toBe(true);
		const placed = await run([
			"apply",
			JSON.stringify([
				{ type: "track.add", params: { id: "trk_voice", type: "audio" } },
				{
					type: "segment.add",
					params: {
						track_id: "trk_voice",
						id: "seg_take",
						at_us: 0,
						duration_us: 12_000_000,
						asset: imported.asset,
					},
				},
				{
					type: "segment.add",
					params: {
						track_id: "trk_voice",
						id: "seg_tail",
						at_us: 12_000_000,
						duration_us: 1_000_000,
						asset: {
							id: "asset_tail",
							kind: "audio",
							name: "tail.wav",
							source: {
								root: "project",
								path: "media/tail.wav",
								sha256: "e".repeat(64),
							},
							props: { duration_us: 1_000_000 },
						},
					},
				},
			]),
		]);
		expect(placed.code, placed.stderr + placed.stdout).toBe(0);

		const before = await run(["show"]);
		const hash = hashDocument(readDoc());
		const job = await run([
			"cuts",
			"suggest",
			"seg_take",
			"--params",
			PARAMS,
			"--wait",
		]);
		expect(job.code, job.stderr + job.stdout).toBe(0);
		expect(job.json.job.status).toBe("done");
		jobId = job.json.job.id;
		const result = job.json.job.result;
		expect(result).toMatchObject({
			segment_id: "seg_take",
			language: "ko",
			heard_words: WORDS.length,
		});
		expect(
			result.suggestions.map(
				(s: {
					id: string;
					kind: string;
					from_us: number;
					to_us: number;
					selectable: boolean;
				}) => [s.id, s.kind, s.from_us / 1e6, s.to_us / 1e6, s.selectable],
			),
		).toEqual([
			["c1", "silence", 0, 1.45, true],
			["c2", "filler", 2.5, 2.8, true],
			["c3", "retake", 2.5, 5.35, true],
			["c4", "silence", 4.65, 5.35, true],
			["c5", "retake", 7.6, 8.75, false],
			["c6", "silence", 9.85, 12, true],
		]);
		expect(result.suggestions[4].blocked).toBe("number");
		// nothing changed: same hash, same history
		expect(hashDocument(readDoc())).toBe(hash);
		const after = await run(["show"]);
		expect(after.json.project.undo.length).toBe(
			before.json.project.undo.length,
		);
		expect(after.json.project.revision).toBe(before.json.project.revision);
		// cuts show lists them as text
		const text = await cli(daemon.dataDir, [
			"--project",
			project,
			"cuts",
			"show",
			jobId,
		]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("c2   filler");
		expect(text.stdout).toContain("[only shown: number]");
	});

	// covers(command): cuts-apply
	test("cuts apply cuts only what is picked, as one history entry, and one undo brings the hash back", async () => {
		const hash = hashDocument(readDoc());
		const before = await run(["show"]);
		// nothing is cut until the person chooses
		const none = await run(["cuts", "apply", jobId]);
		expect(none.code).toBe(1);
		expect(none.json.error.code).toBe("usage");
		// a repeat that differs in a number cannot be picked
		const blocked = await run(["cuts", "apply", jobId, "--pick", "c5"]);
		expect(blocked.code).toBe(1);
		expect(blocked.json.error.code).toBe("blocked");
		expect(hashDocument(readDoc())).toBe(hash);

		const done = await run([
			"cuts",
			"apply",
			jobId,
			"--pick",
			"c1,c2,c3,c4,c6",
		]);
		expect(done.code, done.stderr + done.stdout).toBe(0);
		expect(done.json.picked).toEqual(["c1", "c2", "c3", "c4", "c6"]);
		expect(done.json.removed_us).toBe(1_450_000 + 2_850_000 + 2_150_000);
		const after = await run(["show"]);
		expect(after.json.project.undo.length).toBe(
			before.json.project.undo.length + 1,
		);
		expect(after.json.project.undo.at(-1).label).toBe("잘라 낼 구간 제안 적용");
		const doc = readDoc();
		const voice = kept(doc).filter((s) => s.asset_id !== "asset_tail");
		expect(
			voice.map((s) => [s.at_us, s.source?.in_us, s.source?.out_us]),
		).toEqual([
			[0, 1_450_000, 2_500_000],
			[1_050_000, 5_350_000, 9_850_000],
		]);
		expect(kept(doc).find((s) => s.id === "seg_tail")?.at_us).toBe(
			12_000_000 - 6_450_000,
		);

		const undone = await run(["undo"]);
		expect(undone.code).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);
	});

	test("--all picks every suggestion that can be picked and still leaves the shown one alone", async () => {
		const hash = hashDocument(readDoc());
		const all = await run(["cuts", "apply", jobId, "--all"]);
		expect(all.code, all.stderr + all.stdout).toBe(0);
		expect(all.json.picked).toEqual(["c1", "c2", "c3", "c4", "c6"]);
		expect((await run(["undo"])).code).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);
	});

	test("a segment that is missing or plays no recorded file, and a missing model, are refused before any job starts", async () => {
		const missing = await run([
			"cuts",
			"suggest",
			"seg_nope",
			"--params",
			PARAMS,
		]);
		expect(missing.code).toBe(1);
		expect(missing.json.error.code).toBe("not_found");
		const noModel = await run([
			"cuts",
			"suggest",
			"seg_take",
			"--params",
			JSON.stringify({ model: "no-such-model" }),
		]);
		expect(noModel.code).toBe(1);
		expect(noModel.json.error.code).toBe("unknown_model");
		const usage = await run(["cuts", "apply"]);
		expect(usage.json.error.code).toBe("usage");
	});

	test("an asset that is swapped for another file no longer plays; deleting it makes the suggestions stale", async () => {
		const hash = hashDocument(readDoc());
		const takeAsset = readDoc()
			.tracks.flatMap((t: VideoDocument["tracks"][number]) => t.segments)
			.find((x: { id: string }) => x.id === "seg_take")?.asset_id as string;
		const swapped = await run([
			"apply",
			JSON.stringify([
				{
					type: "asset.replace",
					params: {
						segment_id: "seg_take",
						asset: {
							id: "asset_other_take",
							kind: "audio",
							name: "other.wav",
							source: {
								root: "project",
								path: "media/imported/other.wav",
								sha256: "f".repeat(64),
							},
							props: { duration_us: 12_000_000 },
						},
					},
				},
			]),
		]);
		expect(swapped.code, swapped.stderr + swapped.stdout).toBe(0);
		// the swapped-out file stays in the asset list (the media bin keeps imported files), but no segment plays
		// it any more: nothing to cut
		const unplayed = await run(["cuts", "apply", jobId, "--pick", "c1"]);
		expect(unplayed.code).toBe(1);
		expect(unplayed.json.error.code).toBe("nothing_to_cut");
		// once the old asset is deleted from the list the suggestions are stale
		const gone = await run([
			"apply",
			JSON.stringify([
				{ type: "asset.delete", params: { asset_id: takeAsset } },
			]),
		]);
		expect(gone.code, gone.stderr + gone.stdout).toBe(0);
		const stale = await run(["cuts", "apply", jobId, "--pick", "c1"]);
		expect(stale.code).toBe(1);
		expect(stale.json.error.code).toBe("stale");
		// two entries (the swap and the delete): two undos bring the document back
		expect((await run(["undo"])).code).toBe(0);
		expect((await run(["undo"])).code).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);
	});
});
