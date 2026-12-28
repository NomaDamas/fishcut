// 영상 버전 (#2205) from the CLI: `versions` lists the CapCut drafts the video is linked to that are there now, the same
// list 모든 영상 unfolds. It reads only.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
	root = realpathSync(tempDir("fc-versions."));
	daemon = await startDaemon(root);
	project = join(root, "video");
	expect((await cli(daemon.dataDir, ["create", project, "--json"])).code).toBe(
		0,
	);
});
afterAll(async () => {
	await daemon.stop();
	cleanup(root);
});

// covers(command): video-versions
test("versions lists the linked drafts that are there", async () => {
	const run = (...args: string[]) =>
		cli(daemon.dataDir, ["versions", ...args, "--project", project]);
	expect((await run()).stdout).toContain("no CapCut draft linked");
	const at = join(root, "com.lveditor.draft", "fishcut-260101-demo");
	mkdirSync(at, { recursive: true });
	writeFileSync(join(at, "draft_info.json"), "{}");
	const link = (path: string) =>
		cli(daemon.dataDir, [
			"apply",
			JSON.stringify({
				type: "draft.link",
				params: {
					path,
					name: "demo",
					linked_at: "2026-12-16T00:00:00.000Z",
					sounds: [],
				},
			}),
			"--project",
			project,
		]);
	expect((await link(at)).code).toBe(0);
	expect((await link(`${at}-gone`)).code).toBe(0);
	const a = await run("--json");
	expect(a.code).toBe(0);
	expect(a.json.versions.map((v: { path: string }) => v.path)).toEqual([at]);
	expect((await run()).stdout).toContain("fishcut-260101-demo");
	expect((await run("extra")).code).not.toBe(0);
	expect(readFileSync(join(at, "draft_info.json"), "utf8")).toBe("{}");
});
