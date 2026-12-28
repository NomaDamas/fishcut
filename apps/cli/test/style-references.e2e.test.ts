// 스타일 붙임, 받은 자리 and 스타일 레퍼런스 넣기 (glossary, #1655) through the real daemon and CLI. The fake
// ReferenceDownload provider "downloads" a generated 3-second video, so no network and no yt-dlp is needed, and the
// links are made-up YouTube ids. A download that finishes records its candidate's 받은 자리 by itself; `discover link`
// records the ones downloaded before; `create --style` then starts a project that has the style's references.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

const FAKE = join(REPO, "packages/core/providers/test/fake-download.ts");
const LINK = (id: string) => `https://www.youtube.com/shorts/${id}`;
const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";
const C = "ccccccccccc";
const STYLE = "dev-demo";
let root: string;
let daemon: RunningDaemon;
let analysis: string;
let refA = "";

beforeAll(async () => {
	root = tempDir("fc-style-refs.");
	const video = join(root, "remote.mp4");
	await makeReferenceFixture(video);
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKE,
		FISHCUT_FAKE_DOWNLOAD_FILE: video,
	});
	analysis = join(root, "analysis");
});
afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (args: string[]) => cli(daemon.dataDir, [...args, "--json"]);
const inAnalysis = (args: string[]) => run(["--project", analysis, ...args]);
// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (dir: string): Node =>
	JSON.parse(readFileSync(join(dir, "document.json"), "utf8"));
const saveTagged = async (id: string, style?: string) => {
	expect((await run(["discover", "import", LINK(id)])).code).toBe(0);
	const key = `youtube:${id}`;
	expect((await run(["discover", "save", key])).code).toBe(0);
	if (style) {
		const tagged = await run(["discover", "tag", key, "--style", style]);
		expect(tagged.code, tagged.stderr).toBe(0);
	}
	return key;
};
const candidate = async (key: string) =>
	(await run(["discover", "saved"])).json.candidates.find(
		(c: Node) => c.id === key,
	);

describe("a style's references from the CLI", () => {
	test("a finished download records its candidate's 받은 자리 by itself", async () => {
		expect((await run(["create", analysis, "--name", "analysis"])).code).toBe(
			0,
		);
		const keyA = await saveTagged(A, STYLE);
		const job = await inAnalysis(["reference", "download", LINK(A), "--wait"]);
		expect(job.code, job.stderr).toBe(0);
		refA = job.json.job.result.reference_id;
		const c = await candidate(keyA);
		expect(c.styles).toEqual([STYLE]);
		expect(c.downloads).toHaveLength(1);
		expect(c.downloads[0].asset_id).toBe(refA);
		expect(c.downloads[0].project_dir).toContain("analysis");
		// the candidate is tagged for the style and the link is only in this machine's data folder
		expect(
			readFileSync(join(daemon.dataDir, "reference-discovery.json"), "utf8"),
		).toContain(refA);
		// a link that is no candidate's records nothing and the download still succeeds
		const other = await inAnalysis([
			"reference",
			"download",
			"https://example.com/watch?v=abc",
			"--wait",
		]);
		expect(other.code, other.stderr).toBe(0);
	});

	test("discover link records the references downloaded before their candidate was saved", async () => {
		const early = await inAnalysis([
			"reference",
			"download",
			LINK(B),
			"--wait",
		]);
		expect(early.code, early.stderr).toBe(0);
		const refB = early.json.job.result.reference_id;
		const keyB = await saveTagged(B, STYLE);
		expect((await candidate(keyB)).downloads).toBeUndefined();
		const linked = await inAnalysis(["discover", "link"]);
		expect(linked.code, linked.stderr).toBe(0);
		expect(linked.json.linked).toContainEqual({
			candidate_id: keyB,
			asset_id: refB,
		});
		// a reference whose link is no public video is skipped with its own reason
		expect(linked.json.skipped.map((s: Node) => s.reason)).toEqual([
			"not_a_video_link",
		]);
		expect((await candidate(keyB)).downloads).toHaveLength(1);
		// a project that is not there is an error, nothing is made
		const none = await run([
			"discover",
			"link",
			"--project",
			join(root, "nope"),
		]);
		expect(none.code).toBe(1);
		expect(none.json.error.code).toBe("project_not_found");
		expect(existsSync(join(root, "nope"))).toBe(false);
	});

	test("tag needs a style that exists and a saved candidate; untag releases it", async () => {
		const keyC = await saveTagged(C);
		const bare = await run(["discover", "tag", keyC]);
		expect(bare.code).toBe(1);
		expect(bare.json.error.code).toBe("usage");
		const unknown = await run(["discover", "tag", keyC, "--style", "no-such"]);
		expect(unknown.code).toBe(1);
		expect(unknown.json.error.code).toBe("unknown_style");
		// C is tagged, never downloaded, so a start skips it with its reason
		expect((await run(["discover", "tag", keyC, "--style", STYLE])).code).toBe(
			0,
		);
		const untagged = await run(["discover", "untag", keyC, "--style", "tips"]);
		expect(untagged.json.candidate.styles).toEqual([STYLE]);
	});

	test("create --style alone starts from the style's frame and puts the references in, notes too", async () => {
		// a human note and an agent note on A; B has none
		for (const [actor, text, at] of [
			["human", "사람의 메모", "0.5"],
			["ai", "에이전트의 메모", "1.5"],
		] as const) {
			const added = await inAnalysis([
				"notes",
				"add",
				"--reference",
				refA,
				"--text",
				text,
				"--at",
				at,
				"--actor",
				actor,
			]);
			expect(added.code, added.stderr).toBe(0);
		}
		const sourceBefore = readFileSync(join(analysis, "document.json"));

		const dir = join(root, "started");
		const made = await run(["create", dir, "--style", STYLE]);
		expect(made.code, made.stderr).toBe(0);
		expect(made.json.frame).toBe("letterbox");
		const report = made.json.style_references;
		expect(report.style).toBe(STYLE);
		expect(report.added.map((a: Node) => a.candidate_id).sort()).toEqual([
			`youtube:${A}`,
			`youtube:${B}`,
		]);
		expect(report.skipped.map((s: Node) => [s.candidate_id, s.reason])).toEqual(
			[[`youtube:${C}`, "not_downloaded"]],
		);

		const doc = readDoc(dir);
		expect(doc.style).toBe(STYLE);
		const refs = doc.assets.filter((a: Node) => a.kind === "reference");
		expect(refs).toHaveLength(2);
		const copiedA = refs.find((r: Node) => r.props.source_url === LINK(A));
		const notesA = doc.notes.filter((n: Node) => n.reference_id === copiedA.id);
		expect(notesA.map((n: Node) => [n.author, n.text, n.at_us]).sort()).toEqual(
			[
				["ai", "에이전트의 메모", 1_500_000],
				["human", "사람의 메모", 500_000],
			],
		);
		expect(readdirSync(join(dir, "media/imported")).length).toBe(1);
		// no segment on any track points at a reference
		const refIds = new Set(refs.map((r: Node) => r.id));
		expect(
			doc.tracks
				.flatMap((t: Node) => t.segments)
				.some((s: Node) => refIds.has(s.asset_id)),
		).toBe(false);
		// the source project was only read
		expect(readFileSync(join(analysis, "document.json"))).toEqual(sourceBefore);

		// the human line says what came in and what did not
		const human = await cli(daemon.dataDir, [
			"create",
			join(root, "started-human"),
			"--style",
			STYLE,
		]);
		expect(human.code, human.stderr).toBe(0);
		expect(human.stdout).toContain(
			`style references (${STYLE}): 2 added, 1 skipped`,
		);
		expect(human.stdout).toContain(`skipped youtube:${C}: not_downloaded`);

		// one undo takes the whole start back: the references, their notes and the frame
		const undone = await run(["--project", dir, "undo"]);
		expect(undone.code, undone.stderr).toBe(0);
		const empty = readDoc(dir);
		expect(empty.frame).toBeUndefined();
		expect(
			empty.assets.filter((a: Node) => a.kind === "reference"),
		).toHaveLength(0);
		expect(empty.notes ?? []).toHaveLength(0);
	});

	test("a style that does not exist stops before any project is made; --style goes with create", async () => {
		const dir = join(root, "never");
		const r = await run(["create", dir, "--style", "no-such"]);
		expect(r.code).toBe(1);
		expect(r.json.error.code).toBe("usage");
		expect(r.json.error.message).toContain("dev-demo");
		expect(existsSync(dir)).toBe(false);
		const open = await run(["open", analysis, "--style", STYLE]);
		expect(open.code).toBe(1);
		expect(open.json.error.code).toBe("usage");
		// create --frame F --style S still works as it did, and a style with no references says nothing extra
		const plain = await cli(daemon.dataDir, [
			"create",
			join(root, "plain"),
			"--frame",
			"letterbox",
			"--style",
			"post-story",
		]);
		expect(plain.code, plain.stderr).toBe(0);
		expect(plain.stdout).not.toContain("style references");
	});
});
