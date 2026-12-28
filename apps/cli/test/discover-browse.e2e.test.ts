// `discover browse` and `discover words` (#2837) through a real daemon and CLI: invented links are imported, a word is
// kept, and the command reads the list back with no project and no service.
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
	root = tempDir("fc-browse.");
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_CHANNEL_SYNC: "off",
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
	});
	for (const url of [WATCH, REEL]) {
		const imported = await run("discover", "import", url, "--json");
		expect(imported.code, imported.stderr).toBe(0);
	}
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

test("words are kept, and the list is told as text and as JSON", async () => {
	const added = await run("discover", "words", "add", "lantern tour", "--json");
	expect(added.code, added.stderr).toBe(0);
	expect(added.json.words).toEqual(["lantern tour"]);
	expect((await run("discover", "words")).stdout.trim()).toBe("lantern tour");

	const got = await run("discover", "browse", "--json");
	expect(got.code, got.stderr).toBe(0);
	expect([got.json.ok, got.json.total, got.json.first]).toEqual([true, 2, 0]);
	expect(got.json.groups.words).toEqual([{ word: "lantern tour", count: 0 }]);
	expect(got.json.rows.map((r: { url: string }) => r.url).sort()).toEqual([
		REEL,
		WATCH,
	]);

	const text = await run("discover", "browse", "--platform", "youtube");
	expect(text.code, text.stderr).toBe(0);
	const lines = text.stdout.trimEnd().split("\n");
	expect(lines[0]).toBe("Posts, YouTube, most reaction first");
	expect(lines[1]).toBe(`-  YouTube  -  ${WATCH}`);
	expect(lines.at(-1)).toBe("1 posts");

	// a number a person brought is told as theirs, not as the service's
	const at = new Date().toISOString();
	const brought = await run(
		"discover",
		"import",
		"https://www.youtube.com/watch?v=bbbbbbbbbbb",
		"--params",
		JSON.stringify({
			metrics: { views: 12, observed_at: at },
			evidence: { source: "fixture research", observed_at: at },
		}),
		"--json",
	);
	expect(brought.code, brought.stderr).toBe(0);
	const told = await run("discover", "browse", "--platform", "youtube");
	expect(told.stdout).toContain("views 12 (외부 관측: fixture research)");

	const listed = got.json.rows.find((r: { url: string }) => r.url === WATCH);
	const post = await run("discover", "post", listed.id, "--json");
	expect(post.code, post.stderr).toBe(0);
	expect([post.json.ok, post.json.url, post.json.text]).toEqual([
		true,
		WATCH,
		"",
	]);
	expect((await run("discover", "post", listed.id)).stdout.trim()).toBe(
		`-  YouTube  -  ${WATCH}`,
	);
	const gone = await run("discover", "post", "youtube:zzzzzzzzzzz", "--json");
	expect(gone.code).not.toBe(0);
	expect(gone.json.error.code).toBe("not_found");

	const removed = await run("discover", "words", "remove", "Lantern  Tour");
	expect(removed.code, removed.stderr).toBe(0);
	expect(removed.stdout.trim()).toBe("no saved words");
});

test("what is not one of them is refused", async () => {
	for (const extra of [
		["--days", "14"],
		["--follow", "--word", "lantern"],
		["--word", "absent"],
		["--bogus"],
	]) {
		const got = await run("discover", "browse", ...extra, "--json");
		expect(got.code, extra.join(" ")).not.toBe(0);
		expect(got.json.ok, extra.join(" ")).toBe(false);
	}
	// its options mean nothing anywhere else
	const elsewhere = await run("discover", "saved", "--q", "x", "--json");
	expect(elsewhere.json.error.message).toContain("discover browse");
});
