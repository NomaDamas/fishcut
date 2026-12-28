// composition.build through the real daemon and CLI: the requests it refuses before any process starts (a frame
// that is not a composition frame, missing inputs, words without a measured time, a folder a person made). The
// build itself (the list-card tool over the composition scripts, then composition.render) runs in AC-9
// (scripts/proof/lib/template-check.ts, pair top-list--list-card).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-build.");
	daemon = await startDaemon(root);
	project = join(root, "list");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);
const build = (params: object) =>
	run([
		"job",
		"composition.build",
		"--params",
		JSON.stringify(params),
		"--json",
	]);
const put = (rel: string, text: string) => {
	mkdirSync(dirname(join(project, rel)), { recursive: true });
	writeFileSync(join(project, rel), text);
};

describe("composition.build refusals", () => {
	test("frame, inputs, word times and a person's folder", async () => {
		expect(
			(await cli(daemon.dataDir, ["create", project, "--frame", "list-card"]))
				.code,
		).toBe(0);
		const doc = () =>
			JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
		const before = doc();

		// a frame without a composition tool has nothing to build
		const layered = await build({ frame: "letterbox" });
		expect(layered.json.error.code).toBe("no_composition_tool");
		expect(layered.json.error.message).toContain("no composition tool");

		// the frame's input files are not in the project yet
		const noInputs = await build({});
		expect(noInputs.json.error.code).toBe("not_found");
		expect(noInputs.json.error.message).toContain("script/list.json");
		put("script/list.json", "{}");
		put("script/lines.json", "{}");
		mkdirSync(join(project, "assets/cards"), { recursive: true });

		// no script yet
		const noScript = await build({});
		expect(noScript.json.error.code).toBe("no_script");

		// a script whose words have no measured time
		expect(
			(
				await run([
					"apply",
					"--label",
					"Script",
					JSON.stringify([
						{
							type: "script.set",
							params: { lines: [{ id: "l1", text: "안녕 하세요" }] },
						},
					]),
				])
			).code,
		).toBe(0);
		const untimed = await build({});
		expect(untimed.json.error.code).toBe("words_not_timed");
		expect(untimed.json.error.message).toContain("l1");

		// a folder that is not a build of this job is never replaced
		put("hf/index.html", "mine");
		const mine = await build({});
		expect(mine.json.error.code).toBe("bad_params");
		expect(mine.json.error.message).toContain("not built by composition.build");
		expect(readFileSync(join(project, "hf/index.html"), "utf8")).toBe("mine");

		// nothing above changed the document
		expect(doc().tracks).toEqual(before.tracks);
	});
});
