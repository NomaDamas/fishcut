// `discover shelf` (#2827) through a real daemon and CLI: two invented links are imported and saved, and the command
// reads them back with no project and no service.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const WATCH = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const REEL = "https://www.instagram.com/reel/fixtureReel1/";
let root: string;
let daemon: RunningDaemon;

const run = (...args: string[]) => cli(daemon.dataDir, [...args, "--no-start"]);

beforeAll(async () => {
	root = tempDir("fc-shelf.");
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_CHANNEL_SYNC: "off",
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
	});
	for (const url of [WATCH, REEL]) {
		const imported = await run("discover", "import", url, "--json");
		expect(imported.code, imported.stderr).toBe(0);
		const saved = await run(
			"discover",
			"save",
			imported.json.candidate.id,
			"--json",
		);
		expect(saved.code, saved.stderr).toBe(0);
	}
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

test("the command tells the daemon's shelf, as text and as JSON", async () => {
	const got = await run("discover", "shelf", "--json");
	expect(got.code, got.stderr).toBe(0);
	expect([got.json.ok, got.json.total, got.json.shown]).toEqual([true, 2, 2]);
	expect(got.json.entries.map((e: { url: string }) => e.url)).toEqual([
		REEL,
		WATCH,
	]);
	expect(got.json.entries[0].made).toEqual([]);

	const text = await run(
		"discover",
		"shelf",
		"--platform",
		"youtube",
		"--state",
		"unused",
	);
	expect(text.code, text.stderr).toBe(0);
	const lines = text.stdout.trimEnd().split("\n");
	expect(lines[0]).toBe(
		"References, state unused, YouTube, newest added first",
	);
	expect(lines[1]).toContain(`YouTube  ${WATCH}`);
	expect(lines.at(-1)).toBe("1 references");
});

test("an option that is not one of them is refused", async () => {
	for (const extra of [
		["--state", "old"],
		["--period", "week"],
		["--bogus"],
		["extra"],
	]) {
		const got = await run("discover", "shelf", ...extra, "--json");
		expect(got.code, extra.join(" ")).not.toBe(0);
		expect(got.json.error.code, extra.join(" ")).toBe("usage");
	}
	const elsewhere = await run(
		"discover",
		"saved",
		"--state",
		"unused",
		"--json",
	);
	expect(elsewhere.json.error.message).toContain("discover shelf");
});
