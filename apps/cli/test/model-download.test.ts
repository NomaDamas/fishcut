// `models` and `models download` on a machine without the voice model (#1666): the list says `missing` with the command
// that fetches it, a narration is refused with that command and leaves no trace in the document, and running the command
// makes the model usable. The daemon and the CLI are the real ones; the downloader is packages/core/providers/test/fake-hf.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFakeHf } from "../../../packages/core/providers/test/fake-hf.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const root = tempDir("fc-models.");
const hub = join(root, "hub");
const hold = join(root, "hold");
let daemon: RunningDaemon;
const run = (...args: string[]) => cli(daemon.dataDir, args);
const state = async (id: string) =>
	(await run("models", "--json")).json.models.find(
		(m: { id: string }) => m.id === id,
	).state;

beforeAll(async () => {
	daemon = await startDaemon(root, {
		PATH: installFakeHf(join(root, "bin")),
		HF_HUB_CACHE: hub,
		FISHCUT_FAKE_HF_HOLD: hold,
	});
});
afterAll(async () => {
	await daemon.stop();
	cleanup(root);
});

test("the list says which model is missing and how to fetch it; the command fetches it and the list follows", async () => {
	expect(await state("supertonic-3")).toBe("missing");
	const listed = await run("models");
	expect(listed.stdout).toMatch(
		/^supertonic-3 .* missing$[\s\S]*^fetch a missing one: .*models download supertonic-3 --wait$/m,
	);

	// without --wait the answer comes at once, and asking again tells how far the same download is
	writeFileSync(hold, "");
	const started = await run("models", "download", "supertonic-3", "--json");
	expect(started.code).toBe(0);
	const asked = async () =>
		(await run("models", "download", "supertonic-3", "--json")).json.download;
	const deadline = Date.now() + 10_000;
	let now = await asked();
	while (now.progress === 0 && Date.now() < deadline) now = await asked();
	expect(now).toMatchObject({
		id: started.json.download.id,
		status: "running",
	});
	expect(now.progress).toBeGreaterThan(0);

	rmSync(hold);
	const done = await run("models", "download", "supertonic-3", "--wait");
	expect(done).toMatchObject({ code: 0, stdout: "supertonic-3 done 100%\n" });
	expect(await state("supertonic-3")).toBe("configured");
	expect(existsSync(join(hub, "models--Supertone--supertonic-3"))).toBe(true);
	// a model that is here is said to be here, with nothing fetched
	expect(
		(await run("models", "download", "supertonic-3", "--json")).json.download,
	).toMatchObject({ status: "done", progress: 1 });
}, 60_000);

test("a narration without its model names the command and changes nothing", async () => {
	const project = join(root, "video");
	const inProject = (...args: string[]) => run("--project", project, ...args);
	expect((await run("create", project)).code).toBe(0);
	const lines = [{ id: "l1", text: "First line" }];
	const set = JSON.stringify([{ type: "script.set", params: { lines } }]);
	expect((await inProject("apply", set)).code).toBe(0);
	const revision = async () =>
		(await inProject("show", "--json")).json.project.revision;
	const before = await revision();
	expect(before).toBeNumber();
	// English speaks with Qwen3-TTS, which is not here
	const said = await inProject(
		...["speech", "synthesize", "--skip-stage-check", "--wait"],
		...["--params", '{"language":"en"}'],
	);
	expect(said.code).toBe(1);
	expect(said.stderr).toContain("error model_missing:");
	expect(said.stderr).toMatch(
		/next: .*models download qwen3-tts-customvoice-1\.7b --wait/,
	);
	expect(await revision()).toBe(before);
}, 60_000);

test("a model with nothing to fetch, one nobody knows and extra words are refused", async () => {
	const unknown = await run("models", "download", "no-such-model");
	expect(unknown.code).toBe(1);
	expect(unknown.stderr).toContain("error unknown_model:");
	expect((await run("models", "download", "shazam-unofficial")).code).toBe(1);
	expect((await run("models", "download")).stderr).toContain("error usage:");
	expect((await run("models", "fetch", "supertonic-3")).stderr).toContain(
		"error usage:",
	);
}, 30_000);
