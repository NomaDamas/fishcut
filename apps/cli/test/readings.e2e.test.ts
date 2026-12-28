// 읽기 (#2168) through the real daemon and CLI: `readings show` lists each script line's spoken text and the stretches read
// differently with their source, `readings set` sets this video's reading (one history entry) or, with --user, my 읽기
// 사전 in the data folder, `readings remove` takes it back, and `speech synthesize` makes only the changed line again.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-speech.ts");
let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-readings.");
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (args: string[]) => cli(daemon.dataDir, [...args, "--json"]);
const inProject = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);

// covers(command): script-reading
describe("readings", () => {
	test("show lists the stretches read differently and the words with no reading; set and remove change this video's readings in one history entry each", async () => {
		expect((await run(["create", project])).code).toBe(0);
		const setup = await inProject([
			"apply",
			JSON.stringify([
				{
					type: "script.set",
					params: {
						lines: [
							{ id: "l1", text: "Strategy 2~3배 빨라요" },
							{ id: "l2", text: "Nvidia 24시간을 돌려요" },
							{ id: "l3", text: "AI가 9.7GB를 써요" },
						],
					},
				},
			]),
		]);
		expect(setup.code, setup.stderr).toBe(0);

		// the script keeps the name as written; the number rule reads 2~3배, no entry reads Strategy (#2193)
		const shown = await inProject(["readings"]);
		expect(shown.code, shown.stderr + shown.stdout).toBe(0);
		expect(shown.json.language).toBe("ko");
		const l1 = shown.json.lines[0];
		expect(l1.readings.map((r: { written: string }) => r.written)).toEqual([
			"2~3배",
		]);
		expect(l1.readings[0]).toMatchObject({ spoken: "두세 배", source: "rule" });
		expect(l1.unread).toEqual(["Strategy"]);
		expect(shown.json.lines[1].unread).toEqual(["Nvidia"]);
		// a capital abbreviation and a storage size are read by the rules: spelled, with their number, nothing unread
		const l3 = shown.json.lines[2];
		expect(l3.readings).toMatchObject([
			{ written: "AI", spoken: "에이아이", source: "rule" },
			{ written: "9.7GB", spoken: "구 점 칠 기가바이트", source: "rule" },
		]);
		expect(l3.unread).toEqual([]);

		// check names them once with their lines and exits 2; the synthesis stops on the same words
		const missing = await inProject(["readings", "check"]);
		expect(missing.code).toBe(2);
		expect(missing.json).toEqual({
			language: "ko",
			ok: false,
			words: [
				{ written: "Strategy", lines: ["l1"] },
				{ written: "Nvidia", lines: ["l2"] },
			],
		});
		const refused = await inProject([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			'{"model":"fake-tts-model","voice":"x"}',
		]);
		expect(refused.code).toBe(1);
		expect(refused.json.error.code).toBe("reading_missing");
		expect(refused.json.error.next_command).toContain("readings");

		const api = await inProject(["readings", "set", "Strategy", "스트래티지"]);
		expect(api.code, api.stderr + api.stdout).toBe(0);
		const set = await inProject(["readings", "set", "24시간", "하루"]);
		expect(set.code, set.stderr + set.stdout).toBe(0);
		const after = await inProject(["readings"]);
		const hour = after.json.lines[1].readings.find(
			(r: { written: string }) => r.written === "24시간",
		);
		expect(hour).toMatchObject({ spoken: "하루", source: "project" });
		expect(after.json.lines[0].readings[0]).toMatchObject({
			written: "Strategy",
			spoken: "스트래티지",
			source: "project",
		});
		expect(after.json.lines[0].unread).toEqual([]);
		// a word the voice may say as it is gets its own text as the reading
		expect(
			(await inProject(["readings", "set", "Nvidia", "Nvidia"])).code,
		).toBe(0);
		const covered = await inProject(["readings", "check"]);
		expect(covered.code, covered.stderr).toBe(0);
		expect(covered.json).toMatchObject({ ok: true, words: [] });

		const list = await inProject(["readings", "list"]);
		expect(list.json.project).toEqual([
			{ written: "Strategy", spoken: "스트래티지" },
			{ written: "24시간", spoken: "하루" },
			{ written: "Nvidia", spoken: "Nvidia" },
		]);
		for (const word of ["Strategy", "24시간", "Nvidia"])
			expect((await inProject(["readings", "remove", word])).code).toBe(0);
		expect((await inProject(["readings", "list"])).json.project).toEqual([]);
	});

	test("--user sets my 읽기 사전 in the data folder, per language", async () => {
		const set = await inProject([
			"readings",
			"set",
			"Nvidia",
			"엔비디아",
			"--user",
		]);
		expect(set.code, set.stderr + set.stdout).toBe(0);
		expect(existsSync(join(daemon.dataDir, "readings.json"))).toBe(true);
		const shown = await inProject(["readings"]);
		const gpu = shown.json.lines[1].readings.find(
			(r: { written: string }) => r.written === "Nvidia",
		);
		expect(gpu).toMatchObject({ spoken: "엔비디아", source: "user" });
		// my dictionary covers the word too
		expect((await inProject(["readings", "check"])).json.words).toEqual([
			{ written: "Strategy", lines: ["l1"] },
		]);
		// another language does not see it
		const en = await inProject(["readings", "list", "--lang", "en"]);
		expect(en.json.user).toEqual([]);
		expect(
			(await inProject(["readings", "remove", "Nvidia", "--user"])).code,
		).toBe(0);
		expect(existsSync(join(daemon.dataDir, "readings.json"))).toBe(false);
	});

	test("usage errors", async () => {
		const noSpoken = await inProject(["readings", "set", "Nvidia"]);
		expect(noSpoken.code).toBe(1);
		expect(noSpoken.json.error.code).toBe("usage");
		const unknown = await inProject(["readings", "frob"]);
		expect(unknown.code).toBe(1);
	});
});
