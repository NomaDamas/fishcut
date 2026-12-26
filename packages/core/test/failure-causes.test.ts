// #2222: readers of CapCut drafts, saved history and outside services say which of their failures it was.
import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { audioPackMissing } from "../addons/index.ts";
import { readBackupManifest } from "../capcut/draft/draft-backup.ts";
import { readDraftLinkState } from "../capcut/draft/draft-sync.ts";
import { locateMedia } from "../capcut/media-check.ts";
import { installDataset } from "../discovery/dataset-store.ts";
import { loadHistoryState } from "../history/saved.ts";
import { causeText } from "../providers/error-text.ts";
import { runTool } from "../providers/speech/audio.ts";
import { readJson } from "../providers/video/io.ts";
import { HYPERFRAMES_RUNTIME } from "../providers/visual/hyperframes.ts";
import { installHyperFrames } from "../providers/visual/hyperframes-install.ts";
import { readSkillFile } from "../skill-file.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-causes.")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("draft media: a file that is not there is missing; one that cannot be read is refused with the cause", () => {
	expect(locateMedia(join(root, "none.mp4"), root)).toEqual({
		status: "missing",
	});
	symlinkSync(join(root, "loop-b.mp4"), join(root, "loop-a.mp4"));
	symlinkSync(join(root, "loop-a.mp4"), join(root, "loop-b.mp4"));
	expect(locateMedia(join(root, "loop-a.mp4"), root)).toEqual({
		status: "rejected",
		why: "the file cannot be read (ELOOP)",
	});
});

test("the draft link: damaged JSON and a file that cannot be read differ", () => {
	const damaged = join(root, "damaged");
	mkdirSync(damaged);
	writeFileSync(join(damaged, "link.json"), '{"schema":');
	const folder = join(root, "folder");
	mkdirSync(join(folder, "link.json"), { recursive: true });
	expect(readDraftLinkState(damaged).error?.message).toContain("(SyntaxError)");
	expect(readDraftLinkState(folder).error?.message).toContain("(EISDIR)");
	expect(readDraftLinkState(join(root, "none"))).toEqual({});
});

test("a backup's manifest that is not JSON says so with the cause", () => {
	const backup = join(root, "backup");
	mkdirSync(backup);
	writeFileSync(join(backup, "fishcut-backup.json"), "{");
	expect(() => readBackupManifest(backup)).toThrow(
		/cannot be read as JSON \(SyntaxError\)/,
	);
});

test("saved history: cut off text and a missing part are told apart", () => {
	expect(loadHistoryState('{"schema":').error?.message).toMatch(
		/^saved history is not valid JSON \(10 characters, .+\)$/,
	);
});

test("a tool's stderr loses credentials and home paths", async () => {
	const said = await runTool([
		"/bin/sh",
		"-c",
		`echo 'open /${"Users"}/someone/x.wav?token=SECRETVALUE failed' >&2; exit 3`,
	]).then(
		() => "",
		(error: Error) => error.message,
	);
	expect(said).toStartWith("/bin/sh exited 3: ");
	expect(said).toContain("failed");
	expect(said).not.toContain("SECRETVALUE");
	expect(said).not.toContain("someone");
});

test("a generation answer that is JSON and not an object", async () => {
	await expect(readJson(Response.json([1]))).rejects.toThrow("(객체가 아님)");
	await expect(readJson(new Response("x"))).rejects.toThrow("(HTTP 200, ");
});

const said = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	return "";
};

test("the cause at the end of a sentence: the system's name, else the words without secrets, else unknown", () => {
	expect(causeText(Object.assign(new Error("x"), { code: "EACCES" }))).toBe(
		"EACCES",
	);
	expect(causeText(new Error("bad token=SECRETVALUE"))).toBe(
		"bad token=<redacted>",
	);
	expect(causeText(new Error(""))).toBe("cause not reported");
	expect(causeText(undefined, "원인 미확인")).toBe("원인 미확인");
});

test("a skill file that is not given names the condition that stopped it, and no path", () => {
	const dir = join(root, "skills", "story");
	mkdirSync(join(dir, "references"), { recursive: true });
	writeFileSync(
		join(dir, "SKILL.md"),
		"---\nname: story\ndescription: Plan\n---\n",
	);
	const why = (path: string) => said(() => readSkillFile(root, "story", path));
	expect(why("references/none.md")).toEndWith("(ENOENT)");
	expect(why("references/none/a.md")).toEndWith("(there is no such folder)");
	expect(why("../SKILL.md")).toEndWith(
		"(the path must name a text file under references/ or assets/)",
	);
	writeFileSync(join(dir, "references", "big.md"), "a".repeat(256 * 1024 + 1));
	expect(why("references/big.md")).toEndWith("(Invalid skill file)");
	for (const path of ["references/none.md", "../SKILL.md"])
		expect(why(path)).not.toContain(root);
	writeFileSync(join(dir, "SKILL.md"), "---\nname: other\n---\n");
	expect(why("SKILL.md")).toEndWith(
		"(Invalid frontmatter: name is not the folder name)",
	);
});

test("a dataset folder: not there, not readable and not JSON are three answers", async () => {
	const install = (dir: string) =>
		installDataset(join(root, "data"), dir).then(
			() => "",
			(error: Error) => error.message,
		);
	expect(await install(join(root, "no-set"))).toEndWith("is missing");
	symlinkSync(join(root, "set-b"), join(root, "set-a"));
	symlinkSync(join(root, "set-a"), join(root, "set-b"));
	expect(await install(join(root, "set-a"))).toEndWith(
		"cannot be read (ELOOP)",
	);
	const set = join(root, "set");
	mkdirSync(set);
	expect(await install(set)).toContain("manifest.json is missing: ");
	writeFileSync(join(set, "manifest.json"), "{}");
	chmodSync(join(set, "manifest.json"), 0);
	expect(await install(set)).toBe("manifest.json cannot be read (EACCES)");
	chmodSync(join(set, "manifest.json"), 0o600);
	writeFileSync(join(set, "manifest.json"), "{");
	expect(await install(set)).toBe("manifest.json is not JSON");
});

test("the audio pack's record: none, damaged and of another shape", () => {
	const audio = join(root, "audio");
	mkdirSync(audio);
	expect(audioPackMissing(audio, {})).toContain("has no shared audio pack");
	writeFileSync(join(audio, "pack.json"), "{");
	expect(audioPackMissing(audio, {})).toEndWith("cannot be used (SyntaxError)");
	writeFileSync(join(audio, "pack.json"), '{"tag":1}');
	expect(audioPackMissing(audio, {})).toEndWith(
		"cannot be used (its fields are not a pack's)",
	);
});

test("installing HyperFrames: a damaged pin says so, and bun's words lose their secrets", () => {
	const pin = join(root, "pin");
	mkdirSync(pin);
	for (const name of ["package.json", "bun.lock", "runtime.json"])
		copyFileSync(join(dirname(HYPERFRAMES_RUNTIME), name), join(pin, name));
	const bun = join(root, "bun");
	writeFileSync(
		bun,
		"#!/bin/sh\necho 'GET https://r.example/x?token=SECRETVALUE 403' >&2\nexit 1\n",
	);
	chmodSync(bun, 0o755);
	const runtime = join(pin, "runtime.json");
	const env = { ...process.env, FISHCUT_DATA_DIR: join(root, "hf-data") };
	const refused = said(() => installHyperFrames({ runtime, env, bun }));
	expect(refused).toContain("(exit 1): GET https://r.example/x?<redacted> 403");
	writeFileSync(join(pin, "package.json"), "{");
	expect(said(() => installHyperFrames({ runtime, env, bun }))).toEndWith(
		"(SyntaxError)",
	);
});

test("the scene detector's stderr loses credentials before it is told", () => {
	const bin = join(root, "uv-bin");
	mkdirSync(bin);
	writeFileSync(
		join(bin, "uv"),
		"#!/bin/sh\necho 'download failed HF_TOKEN=SECRETVALUE' >&2\nexit 2\n",
	);
	chmodSync(join(bin, "uv"), 0o755);
	const bundle = join(root, "bundle");
	mkdirSync(join(bundle, "shots"), { recursive: true });
	writeFileSync(join(bundle, "shots", "s1_first.jpg"), "");
	// a process of its own: this one has looked its PATH up already
	const script = join(
		import.meta.dir,
		"../providers/reference/previz-detect.ts",
	);
	const run = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`const { scanPrevizShots } = await import(${JSON.stringify(script)}); console.log((await scanPrevizShots(${JSON.stringify(bundle)}, ["s1"])).unavailable);`,
		],
		{
			env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
		},
	);
	expect(run.stdout.toString().trim()).toBe(
		"scene_detect.py exited 2: download failed HF_TOKEN=<redacted>",
	);
});
