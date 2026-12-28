// 새 판 (#2673): `create --from <project> --edition` through the real daemon and CLI. What the folder copy keeps and
// refuses file by file is apps/server/test/project-edition.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	type RunningDaemon,
	cli as runCli,
	startDaemon,
	tempDir,
} from "./helpers.ts";

/** An invented video link: an analysis project is made from it and nothing is downloaded. */
const LINK = "https://www.youtube.com/shorts/AAAAAAAAAAA";
const WORDS = { title: "제목", description: "설명", tags: ["태그"] };

let root: string;
let daemon: RunningDaemon;
let source: string;

// the daemon is the test's own; the CLI never starts or replaces one
const cli = (args: string[]) =>
	runCli(daemon.dataDir, ["--no-start", ...args, "--json"]);
const ok = async (args: string[]) => {
	const got = await cli(args);
	expect(got.code, `${args.join(" ")}: ${got.stderr || got.stdout}`).toBe(0);
	return got.json;
};
const refused = async (args: string[]) => {
	const got = await cli(args);
	expect(got.code).not.toBe(0);
	return got.stdout + got.stderr;
};
const folders = () => readdirSync(join(root, "projects")).sort();
const state = () =>
	JSON.parse(
		readFileSync(join(daemon.dataDir, "publishing", "state.json"), "utf8"),
	);

beforeAll(async () => {
	root = tempDir("fc-ed.");
	daemon = await startDaemon(root);
	const made = await ok([
		"create",
		join(root, "projects", "source"),
		"--name",
		"터미널 쇼츠",
		"--frame",
		"letterbox",
	]);
	source = made.project.path;
	await ok([
		"--project",
		source,
		"apply",
		JSON.stringify([
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "터미널 한 줄로" },
						{ id: "l2", text: "쇼츠 만들기" },
					],
				},
			},
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["터미널 한 줄로", "쇼츠 만들기"],
				},
			},
		]),
	]);
	writeFileSync(join(source, "plan.md"), "the plan");
	await ok([
		"--project",
		source,
		"publish",
		"copy",
		"--params",
		JSON.stringify(WORDS),
	]);
}, 60_000);

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

describe("create --from <project> --edition", () => {
	test("makes a new edition with the words, under the first video", async () => {
		const made = await ok(["create", "--from", source, "--edition"]);
		expect(made.project.name).toBe("터미널 쇼츠 새 판");
		expect(made.edition).toMatchObject({
			of: source,
			root: source,
			left_out_links: [],
		});
		const first = made.project.path;
		expect(readFileSync(join(first, "plan.md"), "utf8")).toBe("the plan");
		expect(state().copies[first]).toMatchObject(WORDS);
		expect(state().copyHistory[first]).toBeUndefined();

		// an edition of that edition, printed for a person
		const printed = await runCli(daemon.dataDir, [
			"--no-start",
			"create",
			"--from",
			first,
			"--edition",
			"--name",
			"훅 바꾼 것",
		]);
		expect(printed.code, printed.stderr).toBe(0);
		expect(printed.stdout).toContain("created a new edition");
		const second = Object.keys(state().editions).find((p) => p !== first);
		expect(second).toBeDefined();
		expect(state().editions).toEqual({
			[first]: source,
			[second as string]: source,
		});
	}, 60_000);

	test("says which flag to drop, and refuses what holds no video of its own", async () => {
		const empty = (await ok(["create", join(root, "projects", "empty")]))
			.project.path;
		const analysis = (await ok(["create", "--analysis", LINK])).project.path;
		const before = folders();

		expect(await refused(["create", "--edition"])).toContain(
			"--edition needs --from",
		);
		expect(
			await refused([
				"create",
				"--from",
				source,
				"--edition",
				"--lang",
				"en",
				"--frame",
				"letterbox",
			]),
		).toContain("drop --lang and --frame");
		expect(
			await refused(["create", "--analysis", LINK, "--edition"]),
		).toContain("--edition does not go with it");
		expect(await refused(["create", "--from", empty, "--edition"])).toContain(
			"edition_empty",
		);
		expect(
			await refused(["create", "--from", analysis, "--edition"]),
		).toContain("edition_of_analysis");
		const gone = join(root, "projects", "gone");
		expect(await refused(["create", "--from", gone, "--edition"])).toContain(
			"project_not_found",
		);
		// a post names the source instead of a folder (#2725): one of the two, and only for a 새 판
		expect(
			await refused([
				"create",
				"--from",
				source,
				"--post",
				"instagram:a",
				"--edition",
			]),
		).toContain("not both");
		for (const flags of [
			["--post", "instagram:a"],
			["--without-draft-changes"],
		])
			expect(await refused(["create", ...flags])).toContain(
				"go with create --edition",
			);
		expect(
			await refused(["create", "--edition", "--post", "instagram:a"]),
		).toContain("no_post");
		expect(folders()).toEqual(before);
		expect(existsSync(gone)).toBe(false);
	}, 60_000);
});
