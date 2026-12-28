// 초안 삭제 (#2084) from the CLI: `capcut trash <draft>` says whether a finished CapCut draft would be moved to the Trash
// and `capcut trash <draft> --confirm` moves it, through the daemon's `POST /api/projects/:id/capcut-trash` (the card
// menu's call). The daemon is a real process; its CapCut check and its Trash are the test's own programs
// (`FISHCUT_PS_COMMAND`, `FISHCUT_TRASH_COMMAND`, test only), so the real CapCut and the real Trash are never touched.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { draftProjectDir } from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;
let src: string;
let n = 0;
/** What the test's `ps` prints: the file the stub reads. */
let psOutput: string;
let trashDir: string;
let trashLog: string;

const trash = (draft: string, ...flags: string[]) =>
	cli(daemon.dataDir, ["capcut", "trash", draft, ...flags, "--json"]);

/** A drafts root as CapCut keeps it with one copy of the synthetic draft. */
function freshDraft(): { droot: string; draft: string } {
	const droot = join(root, `case-${n++}`, "com.lveditor.draft");
	const draft = join(droot, "fishcut-test-cli-trash");
	mkdirSync(droot, { recursive: true });
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
	writeFileSync(
		join(droot, "root_meta_info.json"),
		JSON.stringify({ root_path: droot, all_draft_store: [] }),
	);
	return { droot, draft };
}

/** Starts the draft's project in the daemon (as a `capcut` edit does) and writes a publish record for it. */
async function published(draft: string, status: string): Promise<string> {
	const r = await fetch("http://localhost/api/capcut/draft-project", {
		method: "POST",
		body: JSON.stringify({ draft, source: draft }),
		unix: daemon.socket,
	} as RequestInit);
	expect(r.status).toBe(200);
	const dir = ((await r.json()) as { project: { path: string } }).project.path;
	const records = join(daemon.dataDir, "publishing", "records");
	mkdirSync(records, { recursive: true });
	const id = `pub-${n++}`;
	writeFileSync(
		join(records, `${id}.json`),
		JSON.stringify({
			id,
			project: dir,
			channelId: "c1",
			platform: "youtube",
			filename: "out.mp4",
			sha256: id,
			bytes: 1,
			title: "t",
			privacy: "private",
			status,
			approval: "a",
			createdAt: new Date().toISOString(),
		}),
	);
	return dir;
}

beforeAll(async () => {
	root = realpathSync(tempDir("fc-trash-cli."));
	src = join(root, "src");
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(src, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	const tools = join(root, "tools");
	mkdirSync(tools);
	psOutput = join(tools, "ps-output");
	writeFileSync(psOutput, "/bin/zsh\n/usr/bin/bun\n");
	trashDir = join(tools, "trash");
	mkdirSync(trashDir);
	trashLog = join(tools, "trash.log");
	const ps = join(tools, "ps.sh");
	writeFileSync(ps, `#!/bin/sh\ncat "${psOutput}"\n`, { mode: 0o755 });
	const mover = join(tools, "trash.sh");
	writeFileSync(
		mover,
		`#!/bin/sh\necho "$1" >> "${trashLog}"\nd=$(mktemp -d "${trashDir}/XXXXXX") && mv "$1" "$d/"\n`,
		{ mode: 0o755 },
	);
	daemon = await startDaemon(root, {
		FISHCUT_PS_COMMAND: ps,
		FISHCUT_TRASH_COMMAND: mover,
	});
});
afterAll(async () => {
	await daemon.stop();
	cleanup(root);
});

const capcutRunning = (running: boolean) =>
	writeFileSync(
		psOutput,
		running
			? "/bin/zsh\n/Applications/CapCut.app/Contents/MacOS/CapCut\n"
			: "/bin/zsh\n",
	);

// covers(command): capcut-draft-trash
describe("capcut trash", () => {
	test("without --confirm it only says whether the draft would be moved", async () => {
		capcutRunning(false);
		const c = freshDraft();
		await published(c.draft, "complete");
		const a = await trash(c.draft);
		expect(a.code).toBe(0);
		expect(a.json).toMatchObject({ ok: true, can: true, draft: c.draft });
		const text = await cli(daemon.dataDir, ["capcut", "trash", c.draft]);
		expect(text.stdout).toContain("would be moved to the Trash");
		expect(text.stdout).toContain("--confirm");
		expect(existsSync(c.draft)).toBe(true);
		expect(existsSync(trashLog)).toBe(false);
	});

	test("with --confirm it moves the draft and the draft project keeps its record", async () => {
		capcutRunning(false);
		const c = freshDraft();
		const dir = await published(c.draft, "complete");
		const a = await trash(c.draft, "--confirm");
		expect(a.code).toBe(0);
		expect(a.json.ok).toBe(true);
		expect(a.json.draft).toBe(c.draft);
		expect(existsSync(c.draft)).toBe(false);
		expect(
			readdirSync(trashDir, { recursive: true, encoding: "utf8" }).some((f) =>
				f.endsWith("/fishcut-test-cli-trash"),
			),
		).toBe(true);
		expect(readFileSync(trashLog, "utf8")).toContain(c.draft);
		expect(
			JSON.parse(readFileSync(join(dir, "draft-trashed.json"), "utf8")).draft,
		).toBe(c.draft);
		expect(existsSync(join(dir, "link.json"))).toBe(true);
		expect(dir).toBe(draftProjectDir(daemon.dataDir, c.draft));
		// CapCut's own list is left as it was
		expect(
			JSON.parse(readFileSync(join(c.droot, "root_meta_info.json"), "utf8")),
		).toEqual({ root_path: c.droot, all_draft_store: [] });
		// a second time is refused and says why
		const again = await trash(c.draft, "--confirm");
		expect(again.code).not.toBe(0);
		expect(again.json.error.code).toBe("draft_trash_done");
	});

	test("it refuses while CapCut runs, and works once CapCut is quit", async () => {
		const c = freshDraft();
		await published(c.draft, "complete");
		capcutRunning(true);
		const refused = await trash(c.draft, "--confirm");
		expect(refused.code).not.toBe(0);
		expect(refused.json.error.code).toBe("draft_trash_capcut_running");
		expect(refused.json.error.message).toContain("Quit CapCut");
		expect(existsSync(c.draft)).toBe(true);
		const dry = await trash(c.draft);
		expect(dry.code).toBe(1);
		expect(dry.json).toMatchObject({
			ok: false,
			can: false,
			code: "draft_trash_capcut_running",
		});
		capcutRunning(false);
		const moved = await trash(c.draft, "--confirm");
		expect(moved.code).toBe(0);
		expect(existsSync(c.draft)).toBe(false);
	});

	test("a draft whose video was not published through Fishcut is refused", async () => {
		capcutRunning(false);
		const c = freshDraft();
		await published(c.draft, "failed");
		const a = await trash(c.draft, "--confirm");
		expect(a.code).not.toBe(0);
		expect(a.json.error.code).toBe("draft_trash_not_published");
		expect(existsSync(c.draft)).toBe(true);
	});

	test("a draft with no Fishcut draft project at all, and a wrong command line", async () => {
		const c = freshDraft();
		const none = await trash(c.draft, "--confirm");
		expect(none.code).not.toBe(0);
		expect(none.json.error.code).toBe("not_found");
		expect(existsSync(c.draft)).toBe(true);
		const usage = await cli(daemon.dataDir, ["capcut", "trash", "--json"]);
		expect(usage.json.error.code).toBe("usage");
		const flag = await cli(daemon.dataDir, [
			"capcut",
			"trash",
			c.draft,
			"--out",
			"x",
			"--json",
		]);
		expect(flag.json.error.code).toBe("usage");
	});
});
