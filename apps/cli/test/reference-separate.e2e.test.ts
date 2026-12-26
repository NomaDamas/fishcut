// 소리 분리 of a reference through the real daemon and CLI (#904; command side of AC-5). The fake separator
// (FISHCUT_PROVIDER_MODULES) writes the fixture's own tone as 말소리 and a quiet bed with bursts at 1.2 s and 2.4 s
// as 배경음. `reference separate` puts the two files under media/stems/<run>/, writes their paths and the model on the
// reference (reference.set_stems) and leaves one 효과음 후보 note per burst, all in one system entry. The daemon serves
// each file at media/<id>/stems/<stem>. An analysis keeps the candidates and a second 소리 분리 keeps the analysis notes
// and a person's note; undo takes a run back.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKES = [
	join(REPO, "packages/core/providers/test/fake-separation.ts"),
	join(REPO, "packages/core/providers/test/fake-reference.ts"),
].join(":");
let root: string;
let daemon: RunningDaemon;
let project: string;
let refId = "";
let projectId = "";

beforeAll(async () => {
	root = tempDir("fc-separate.");
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKES });
	project = join(root, "short");
	const video = join(root, "ref.mp4");
	await makeReferenceFixture(video);
	const run0 = (args: string[]) =>
		cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
	expect((await run0(["create", project, "--name", "sep"])).code).toBe(0);
	const added = await run0(["reference", "add", video]);
	expect(added.code, added.stderr).toBe(0);
	refId = added.json.reference_id;
	projectId = (await run0(["show"])).json.project.id;
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (): Node =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const refOf = (doc: Node) => doc.assets.find((m: Node) => m.id === refId);
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
const SEPARATE = [
	"reference",
	"separate",
	"",
	"--params",
	JSON.stringify({ model: "fake-separation-model" }),
	"--wait",
];
const separate = () => run(SEPARATE.map((a) => (a === "" ? refId : a)));
const sfxTimes = (doc: Node) =>
	(doc.notes ?? [])
		.filter((n: Node) => n.text.startsWith("효과음 후보:"))
		.map((n: Node) => n.at_us)
		.sort((a: number, b: number) => a - b);
const near = (got: number[], want: number[]) =>
	got.length === want.length &&
	got.every((g, i) => Math.abs(g - (want[i] ?? 0)) <= 15_000);

describe("소리 분리 from the CLI", () => {
	// covers(command): reference-separate
	test("reference separate keeps 말소리 and 배경음 on the reference and leaves 효과음 후보 notes in one system entry", async () => {
		const before = readDoc();
		const job = await separate();
		expect(job.code, job.stderr).toBe(0);
		expect(job.json.job.status).toBe("done");
		const r = job.json.job.result;
		expect(r).toMatchObject({
			reference_id: refId,
			model: "fake-separation-model",
			separated_with: "fake-separation 1",
			candidates: 2,
			replaced: 0,
		});
		expect(r.vocals_path).toMatch(
			/^media\/stems\/run_[0-9a-f]{12}\/vocals\.wav$/,
		);
		expect(r.background_path).toBe(
			r.vocals_path.replace("vocals.wav", "background.wav"),
		);
		for (const rel of [r.vocals_path, r.background_path])
			expect(existsSync(join(project, rel))).toBe(true);
		const doc = readDoc();
		expect(refOf(doc).props).toMatchObject({
			vocals_path: r.vocals_path,
			background_path: r.background_path,
			separated_with: "fake-separation 1",
		});
		expect(doc.tracks).toEqual(before.tracks);
		const notes = (await run(["notes", "--reference", refId])).json.notes;
		expect(
			notes.map((n: Node) => [n.text.split(":")[0], n.author, n.reference_id]),
		).toEqual([
			["효과음 후보", "system", refId],
			["효과음 후보", "system", refId],
		]);
		expect(
			near(sfxTimes(doc), [1_200_000, 2_400_000]),
			JSON.stringify(notes),
		).toBe(true);
		expect((await run(["notes"])).json.notes).toEqual([]);
		const shown = await run(["show"]);
		expect(shown.json.project.undo.at(-1)).toMatchObject({
			label: "소리 분리",
			actor: "system",
		});
		const listed = await cli(daemon.dataDir, [
			"--project",
			project,
			"reference",
			"list",
		]);
		expect(listed.stdout).toContain(
			`; 소리 분리 ${r.vocals_path} ${r.background_path}`,
		);
	});

	test("the daemon serves each part of the 소리 분리 as sound", async () => {
		const doc = readDoc();
		for (const stem of ["vocals", "background"]) {
			const res = await fetch(
				`http://localhost/api/projects/${projectId}/media/${refId}/stems/${stem}`,
				{ unix: daemon.socket },
			);
			expect(res.status).toBe(200);
			expect(res.headers.get("content-type")).toContain("audio/");
			const body = new Uint8Array(await res.arrayBuffer());
			expect(body.length).toBe(
				readFileSync(join(project, refOf(doc).props[`${stem}_path`])).length,
			);
		}
		const bad = await fetch(
			`http://localhost/api/projects/${projectId}/media/${refId}/stems/drums`,
			{ unix: daemon.socket },
		);
		expect(bad.status).toBe(404);
	});

	test("an analysis keeps the candidates; a second 소리 분리 replaces only its own notes; undo takes it back", async () => {
		const analysed = await run([
			"reference",
			"analyze",
			refId,
			"--params",
			JSON.stringify({ model: "fake-reference-model" }),
			"--wait",
		]);
		expect(analysed.code, analysed.stderr).toBe(0);
		expect(analysed.json.job.result).toMatchObject({ notes: 5, replaced: 0 });
		const mine = await run([
			"notes",
			"add",
			"--reference",
			refId,
			"--at",
			"1.5",
			"--text",
			"효과음 후보: 사람이 쓴 글",
			"--actor",
			"human",
		]);
		expect(mine.code, mine.stderr).toBe(0);
		const first = readDoc();
		expect(near(sfxTimes(first), [1_200_000, 1_500_000, 2_400_000])).toBe(true);
		const again = await separate();
		expect(again.code, again.stderr).toBe(0);
		expect(again.json.job.result).toMatchObject({ candidates: 2, replaced: 2 });
		const second = readDoc();
		expect(refOf(second).props.vocals_path).not.toBe(
			refOf(first).props.vocals_path,
		);
		const kept = (doc: Node) =>
			doc.notes
				.filter(
					(n: Node) =>
						!(n.author === "system" && n.text.startsWith("효과음 후보:")),
				)
				.map((n: Node) => n.id);
		expect(kept(second)).toEqual(kept(first));
		const undone = await run(["undo"]);
		expect(undone.json.undone.map((e: Node) => e.label)).toEqual(["소리 분리"]);
		const back = readDoc();
		expect(refOf(back).props).toEqual(refOf(first).props);
		expect(back.notes.map((n: Node) => n.id)).toEqual(
			first.notes.map((n: Node) => n.id),
		);
		// the first run's files are still there for the undone document
		expect(existsSync(join(project, refOf(back).props.vocals_path))).toBe(true);
	});

	test("a reference with no rea-video 분석 묶음 has no 분석 기록; with typed sounds in it, 소리 분리 leaves those instead of loudness candidates", async () => {
		const none = await run(["reference", "record", refId]);
		expect(none.code).toBe(1);
		expect(none.json.error.code).toBe("not_analyzed");
		const dir = join(project, "analysis", "references", refId, "rea-video");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "breakdown.json"),
			JSON.stringify({
				summary: { duration: 3 },
				shots: [],
				audio: {
					sfx: {
						events: [
							{
								t: 0.5,
								dur: 0.2,
								type: "pop",
								level_db: -30,
								source: "effects_stem",
							},
						],
					},
				},
			}),
		);
		const got = await run(["reference", "record", refId]);
		expect(got.code, got.stderr).toBe(0);
		expect(got.json.record.sfx).toMatchObject([
			{ at_us: 500_000, type: "pop" },
		]);
		const done = await separate();
		expect(done.code, done.stderr).toBe(0);
		// the loudness path would leave 1.2 s and 2.4 s; the typed event replaces it
		// (1.5 s is the person's note an earlier test left; it stays)
		expect(sfxTimes(readDoc())).toEqual([500_000, 1_500_000]);
		expect(readDoc().notes.find((n: Node) => n.at_us === 500_000).text).toBe(
			"효과음 후보: pop (rea-video, -30 dB)",
		);
		rmSync(dir, { recursive: true, force: true });
		const again = await separate();
		expect(again.code, again.stderr).toBe(0);
		expect(sfxTimes(readDoc())).toEqual([1_200_000, 1_500_000, 2_400_000]);
	});

	test("bad requests are refused before any process starts", async () => {
		const code = async (args: string[]) => (await run(args)).json.error.code;
		expect(await code(["reference", "separate", "nope"])).toBe("not_found");
		const text = await run([
			"apply",
			JSON.stringify({
				type: "asset.add",
				params: { id: "txt_s", kind: "text", props: { text: "a" } },
			}),
		]);
		expect(text.code, text.stderr).toBe(0);
		expect(await code(["reference", "separate", "txt_s"])).toBe(
			"not_a_reference",
		);
		expect(
			await code([
				"reference",
				"separate",
				refId,
				"--params",
				JSON.stringify({ model: "scene-cuts-whisper" }),
			]),
		).toBe("unknown_model");
		expect(
			await code([
				"reference",
				"separate",
				refId,
				"--params",
				JSON.stringify({ stems: 4 }),
			]),
		).toBe("bad_params");
		const usage = await run(["reference", "separate"]);
		expect(usage.code).not.toBe(0);
		// set by hand, a path outside media/stems is refused by the reference's field rules
		const outside = await run([
			"apply",
			JSON.stringify({
				type: "reference.set_stems",
				params: {
					reference_id: refId,
					vocals_path: "../x.wav",
					background_path: "media/stems/a/background.wav",
					separated_with: "x",
				},
			}),
		]);
		expect(outside.code).toBe(1);
	});
});
