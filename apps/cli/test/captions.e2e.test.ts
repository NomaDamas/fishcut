// 자동 자막 through the real daemon and CLI (#1143; command side of AC-5). A 12 s voice take plays from 2 s on the
// timeline, trimmed to its file's 1 s .. 11 s; the fake transcription provider (FISHCUT_PROVIDER_MODULES, words from
// FISHCUT_FAKE_TRANSCRIPT) "hears" words on the file's clock. `job captions.generate` puts them on a 자막 track at
// their timeline times (file time - 1 s + 2 s) as ONE history entry; words outside the played range are left out; a
// second run with replace takes the place of the first; one undo brings back the document hash.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	findAsset,
	hashDocument,
	type VideoDocument,
} from "@fishcut/core/document";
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
/** On the file's clock; the first word is before the played range (1 s .. 11 s) and is not heard on the timeline. */
const WORDS = [
	w("잘린", 0.2, 0.6),
	w("안녕하세요.", 1.6, 2.4),
	w("오늘은", 2.9, 3.4),
	w("자막을", 3.4, 3.9),
	w("만듭니다.", 3.9, 4.5),
	w("다음", 6.0, 6.4),
	w("문장입니다.", 6.4, 7.1),
];

let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-captions.");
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
const captions = (doc: VideoDocument) =>
	doc.tracks
		.filter((t) => t.name === "자막")
		.flatMap((t) => t.segments)
		.map((s) => [
			findAsset(doc, s.asset_id)?.props.text,
			s.at_us / 1e6,
			(s.at_us + s.duration_us) / 1e6,
		]);
const PARAMS = { model: "fake-transcribe-model" };

describe("자동 자막 from the CLI", () => {
	// covers(command): auto-captions
	test("job captions.generate puts the heard words on a 자막 track at timeline times as one history entry; replace takes the old place; undo restores", async () => {
		expect((await run(["create", project, "--name", "take"])).code).toBe(0);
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
		const projectId = (await run(["show"])).json.project.id as string;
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
						at_us: 2_000_000,
						duration_us: 10_000_000,
						source: { in_us: 1_000_000, out_us: 11_000_000 },
						asset: imported.asset,
					},
				},
			]),
		]);
		expect(placed.code, placed.stderr + placed.stdout).toBe(0);
		const hash = hashDocument(readDoc());
		const before = (await run(["show"])).json.project.undo.length as number;

		const job = await run([
			"job",
			"captions.generate",
			"--params",
			JSON.stringify(PARAMS),
			"--wait",
		]);
		expect(job.code, job.stderr + job.stdout).toBe(0);
		expect(job.json.job.status).toBe("done");
		expect(job.json.job.result).toMatchObject({
			model: "fake-transcribe-model",
			language: "ko",
			files: 1,
			heard_words: WORDS.length - 1,
			captions: 3,
			removed: 0,
		});
		const doc = readDoc();
		// a cue ends with a sentence; file time - 1 s (the source start) + 2 s (the segment start)
		expect(captions(doc)).toEqual([
			["안녕하세요.", 2.6, 3.4],
			["오늘은 자막을 만듭니다.", 3.9, 5.5],
			["다음 문장입니다.", 7.0, 8.1],
		]);
		const after = await run(["show"]);
		expect(after.json.project.undo.length).toBe(before + 1);
		expect(after.json.project.undo.at(-1).label).toBe("자동 자막");

		// again with replace: the same subtitles, on the same track, nothing doubled
		const again = await run([
			"job",
			"captions.generate",
			"--params",
			JSON.stringify({ ...PARAMS, replace: true }),
			"--wait",
		]);
		expect(again.code, again.stderr + again.stdout).toBe(0);
		expect(again.json.job.result).toMatchObject({ captions: 3, removed: 3 });
		expect(captions(readDoc()).length).toBe(3);
		expect(readDoc().tracks.filter((t) => t.name === "자막").length).toBe(1);

		expect((await run(["undo"])).code).toBe(0);
		expect((await run(["undo"])).code).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);
	});

	test("a timeline without recorded sound and an unknown model are refused before any job starts", async () => {
		const noModel = await run([
			"job",
			"captions.generate",
			"--params",
			JSON.stringify({ model: "no-such-model" }),
		]);
		expect(noModel.code).toBe(1);
		expect(noModel.json.error.code).toBe("unknown_model");
		const muted = await run([
			"apply",
			JSON.stringify({
				type: "track.set",
				params: { track_id: "trk_voice", muted: true },
			}),
		]);
		expect(muted.code).toBe(0);
		const nothing = await run([
			"job",
			"captions.generate",
			"--params",
			JSON.stringify(PARAMS),
		]);
		expect(nothing.code).toBe(1);
		expect(nothing.json.error.code).toBe("nothing_to_hear");
	});
});
