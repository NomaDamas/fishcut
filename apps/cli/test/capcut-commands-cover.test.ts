// `capcut cover set` on a synthetic draft with small files made by the pinned ffmpeg (all values fake).
// Tests that prove a feature-table row carry `[feature: <id>]` (AC-4 reads the names).

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	canonicalPath,
	lockDraftProject,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, ffmpegBuildId, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { runCoverSet } from "../src/capcut-edit/asset.ts";
import { DraftHistory } from "../src/capcut-edit/history.ts";
import { roundTripAll } from "../src/capcut-roundtrip.ts";
import { run } from "../src/cli.ts";
import { CliFailure } from "../src/client.ts";
import { EDIT_DATA_DIR } from "./capcut-edit-env.ts";

const have = ffmpegMissing() === undefined;
const maybe = have ? test : test.skip;
const temp = mkdtempSync(join(tmpdir(), "capcut-cover-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
const picture = join(temp, "picture.png");
const clip = join(temp, "clip.mp4");
function ff(args: string[]) {
	const r = spawnSync(FFMPEG, ["-y", "-v", "error", ...args], {
		encoding: "utf8",
	});
	if (r.status !== 0) throw new Error(r.stderr);
}
if (have) {
	ff([
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=2000x1000",
		"-frames:v",
		"1",
		picture,
	]);
	// the left half turns white at 2s
	ff([
		"-f",
		"lavfi",
		"-i",
		"color=c=black:s=320x180:r=30:d=4,drawbox=x=0:y=0:w=160:h=180:color=white:t=fill:enable='gte(t,2)'",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		clip,
	]);
}

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}
let n = 0;
const fresh = (l: string) => join(temp, `${l}-${n++}`);
const jpegSize = (file: string) => {
	const r = spawnSync(
		FFMPEG.replace(/ffmpeg$/, "ffprobe"),
		[
			"-v",
			"error",
			"-show_entries",
			"stream=width,height",
			"-of",
			"csv=p=0",
			file,
		],
		{ encoding: "utf8" },
	);
	return r.stdout.trim();
};
function leftBrightness(jpg: string): number {
	const r = spawnSync(
		FFMPEG,
		[
			"-v",
			"error",
			"-i",
			jpg,
			"-vf",
			"crop=iw/2:ih:0:0,scale=1:1,format=gray",
			"-f",
			"rawvideo",
			"-",
		],
		{ encoding: "buffer" },
	);
	return (r.stdout as Buffer)[0] as number;
}
function roundTrips(draft: string): void {
	const dir = fresh("rt");
	mkdirSync(dir);
	symlinkSync(draft, join(dir, "d"));
	expect(roundTripAll(dir, "core")).toMatchObject({
		drafts: 1,
		changed: 0,
		lostFields: 0,
		errors: 0,
	});
}

describe("cover set", () => {
	maybe(
		"--image becomes draft_cover.jpg, scaled to 1280 wide; the timeline does not change [feature: cover]",
		async () => {
			const out = fresh("cover");
			const r = await cli([
				"cover",
				"set",
				basic,
				"--image",
				picture,
				"--out",
				out,
				"--json",
			]);
			expect(r.err).toBe("");
			expect(JSON.parse(r.out)).toMatchObject({
				verified: true,
				mode: "new",
				files: ["draft_cover.jpg"],
			});
			const head = readFileSync(join(out, "draft_cover.jpg")).subarray(0, 3);
			expect([...head]).toEqual([0xff, 0xd8, 0xff]);
			expect(jpegSize(join(out, "draft_cover.jpg"))).toBe("1280,640");
			// nothing that draws changed
			expect(readFileSync(join(out, "draft_info.json"), "utf8")).toBe(
				readFileSync(join(basic, "draft_info.json"), "utf8"),
			);
			roundTrips(out);
			// the source draft is untouched
			expect(existsSync(join(basic, "draft_cover.jpg"))).toBe(false);
		},
	);

	maybe(
		"--segment cuts the frame at --at from the 조각's own file, and a second set replaces the cover [feature: cover]",
		async () => {
			const withClip = fresh("clip");
			await cli([
				"asset",
				"add",
				basic,
				"--video",
				clip,
				"--at",
				"0s",
				"--out",
				withClip,
			]);
			const show = JSON.parse(
				(await cli(["show", withClip, "--json"])).out,
			) as {
				tracks: { segments: { id: string; name?: string }[] }[];
			};
			const seg = show.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.name === "clip.mp4") as { id: string };
			const late = fresh("late");
			const r = await cli([
				"cover",
				"set",
				withClip,
				"--segment",
				seg.id,
				"--at",
				"2500ms",
				"--out",
				late,
			]);
			expect(r.err).toBe("");
			expect(leftBrightness(join(late, "draft_cover.jpg"))).toBeGreaterThan(
				200,
			);
			const again = fresh("again");
			await cli([
				"cover",
				"set",
				late,
				"--segment",
				seg.id,
				"--at",
				"1s",
				"--out",
				again,
				"--json",
			]);
			expect(leftBrightness(join(again, "draft_cover.jpg"))).toBeLessThan(50);
			roundTrips(again);
		},
	);

	maybe(
		"both or neither source, a time with --image, a missing file and a 조각 that is not video are refused",
		async () => {
			const t = (flags: string[]) =>
				cli(["cover", "set", basic, ...flags, "--out", fresh("bad")]);
			expect((await t([])).err).toContain("--image");
			expect((await t(["--image", picture, "--segment", "x"])).err).toContain(
				"not both",
			);
			expect((await t(["--image", picture, "--at", "1s"])).err).toContain(
				"--segment",
			);
			expect((await t(["--image", join(temp, "gone.png")])).err).toContain(
				"is not a file",
			);
			const text = (
				JSON.parse((await cli(["show", basic, "--json"])).out) as {
					tracks: { segments: { id: string; kind: string }[] }[];
				}
			).tracks
				.flatMap((x) => x.segments)
				.find((s) => s.kind === "text") as { id: string };
			expect((await t(["--segment", text.id])).err).toContain("video 조각");
		},
	);

	maybe(
		"an in-place cover set waits for the draft's edit lock like every other writer (#1416)",
		async () => {
			const draft = join(temp, `fishcut-test-cover-lock-${n++}`);
			cpSync(basic, draft, { recursive: true });
			const release = lockDraftProject(
				DraftHistory.dirOf(EDIT_DATA_DIR, draft),
				canonicalPath(draft),
			);
			try {
				const r = await cli(["cover", "set", draft, "--image", picture]);
				expect(r.code).toBe(1);
				expect(r.err).toContain("another Fishcut process is writing");
				expect(existsSync(join(draft, "draft_cover.jpg"))).toBe(false);
			} finally {
				release();
			}
			const r = await cli(["cover", "set", draft, "--image", picture]);
			expect(r.err).toBe("");
			expect(existsSync(join(draft, "draft_cover.jpg"))).toBe(true);
		},
	);

	maybe(
		"cover set leaves another writer's staging folder beside the draft alone (#1416)",
		async () => {
			const parent = join(temp, `side-${n++}`);
			const draft = join(parent, "fishcut-test-cover-side");
			cpSync(basic, draft, { recursive: true });
			// what a write of the same draft by another process (the daemon) holds while it runs
			const staging = join(parent, ".fishcut-test-cover-side.fishcut-writing");
			mkdirSync(staging);
			writeFileSync(join(staging, "draft_info.json"), "{}");
			const r = await cli(["cover", "set", draft, "--image", picture]);
			expect(r.err).toBe("");
			expect(existsSync(join(staging, "draft_info.json"))).toBe(true);
		},
	);

	maybe(
		"an in-place cover set backs the draft up in its project in the data folder, not beside it (#1480)",
		async () => {
			const parent = join(temp, `side-${n++}`);
			const draft = join(parent, "fishcut-test-cover-backup");
			cpSync(basic, draft, { recursive: true });
			const r = await cli([
				"cover",
				"set",
				draft,
				"--image",
				picture,
				"--json",
			]);
			expect(r.err).toBe("");
			const { backup } = JSON.parse(r.out) as { backup: string };
			expect(readdirSync(parent)).toEqual(["fishcut-test-cover-backup"]);
			expect(
				readdirSync(join(DraftHistory.dirOf(EDIT_DATA_DIR, draft), "backups")),
			).toEqual([backup.split("/").pop() as string]);
			expect(existsSync(join(backup, "draft_cover.jpg"))).toBe(false);
		},
	);

	/**
	 * `cover set --in-place` in a child CLI whose ffmpeg is a stand-in: it runs `shell` (another writer saving the
	 * draft while the frame is made, the gap before the lock), then makes a JPEG.
	 */
	function coverSetWhile(draft: string, shell: string) {
		const id = ffmpegBuildId(resolve(import.meta.dir, "../../.."));
		expect(id).toBeDefined();
		const cache = fresh("ffmpeg-cache");
		const bin = join(cache, "builds", id as string, "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(
			join(bin, "ffmpeg"),
			`#!/bin/sh\n${shell}\nfor a; do last="$a"; done\nprintf '\\377\\330\\377\\340fake' > "$last"\n`,
		);
		chmodSync(join(bin, "ffmpeg"), 0o755);
		const anyFile = join(draft, "draft_info.json");
		return spawnSync(
			process.execPath,
			[
				resolve(import.meta.dir, "../main.ts"),
				"capcut",
				"cover",
				"set",
				draft,
				"--image",
				anyFile,
				"--in-place",
			],
			{
				encoding: "utf8",
				env: {
					...process.env,
					FISHCUT_FFMPEG_CACHE: cache,
					FISHCUT_DATA_DIR: EDIT_DATA_DIR,
				},
			},
		);
	}

	test("a draft written by someone else while the cover was being made is not overwritten with the old read (#1416)", () => {
		const draft = join(temp, `fishcut-test-cover-race-${n++}`);
		cpSync(basic, draft, { recursive: true });
		const timelines = [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		];
		const changed = join(temp, `changed-${n++}.json`);
		const doc = JSON.parse(
			readFileSync(join(draft, timelines[0] as string), "utf8"),
		);
		doc.fishcut_test_other_write = 1;
		writeFileSync(changed, JSON.stringify(doc));
		const r = coverSetWhile(
			draft,
			timelines
				.map((rel) => `cp "${changed}" "${join(draft, rel)}"`)
				.join("\n"),
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("changed");
		expect(r.stderr).toContain("retryable: yes");
		for (const rel of timelines)
			expect(JSON.parse(readFileSync(join(draft, rel), "utf8"))).toHaveProperty(
				"fishcut_test_other_write",
				1,
			);
		expect(existsSync(join(draft, "draft_cover.jpg"))).toBe(false);
	});

	// e599755b9, 6e8e0c997: any new directory or file created between the read and the write
	// must survive; an in-place cover cannot commit against that older directory tree.
	for (const kind of ["directory", "file"]) {
		test(`concurrent ${kind} at generated depths prevents a stale cover write`, () => {
			for (const depth of [1, 3]) {
				const draft = join(temp, `fishcut-test-cover-empty-${n++}`);
				cpSync(basic, draft, { recursive: true });
				const nested = join(
					draft,
					...Array.from({ length: depth }, (_, i) => `new-${i}`),
				);
				const entry = join(nested, "entry");
				const write =
					kind === "directory"
						? `mkdir -p "${entry}"`
						: `mkdir -p "${nested}" && touch "${entry}"`;
				const r = coverSetWhile(draft, write);
				expect(r.status).toBe(1);
				expect(r.stderr).toContain("retryable: yes");
				expect(existsSync(entry)).toBe(true);
				expect(existsSync(join(draft, "draft_cover.jpg"))).toBe(false);
			}
		});
	}

	maybe(
		"a daemon of an older build (no draft-cover request) is one failure, daemon_outdated, and nothing is written (#1516)",
		async () => {
			const draft = join(temp, `fishcut-test-cover-old-${n++}`);
			cpSync(basic, draft, { recursive: true });
			const dataDir = realpathSync(mkdtempSync(join("/tmp", "fc-cover-old.")));
			const requests: string[] = [];
			// an old daemon: it answers /health without telling whether it is busy (kept) and knows no route of #1516
			const server = Bun.serve({
				unix: join(dataDir, "daemon.sock"),
				fetch(req) {
					const path = new URL(req.url).pathname;
					requests.push(`${req.method} ${path}`);
					if (path === "/health")
						return Response.json({
							build_id: "000000000000-1",
							git_sha: "0000000000000000000000000000000000001516",
							pid: process.pid,
						});
					return Response.json(
						{
							ok: false,
							error: {
								code: "not_found",
								message: `no route ${req.method} ${path}`,
								retryable: false,
								next_command: null,
								next_argv: null,
							},
						},
						{ status: 404 },
					);
				},
			});
			try {
				const error = await runCoverSet(
					draft,
					{ image: picture },
					{
						inPlace: true,
						dryRun: false,
						cwd: temp,
						history: { dataDir, notice: () => {} },
					},
				).catch((e: unknown) => e);
				expect(error).toBeInstanceOf(CliFailure);
				const body = (error as CliFailure).error;
				expect(body.code).toBe("daemon_outdated");
				expect(body.message).toContain("cannot write a CapCut draft's cover");
				expect(body.next_argv?.slice(-3)).toEqual([
					"stop",
					"--data-dir",
					dataDir,
				]);
				expect(requests).toContain("POST /api/capcut/draft-cover");
				// the CLI did not write the cover itself: no cover, no backup, no draft project folder
				expect(existsSync(join(draft, "draft_cover.jpg"))).toBe(false);
				expect(readdirSync(join(draft, ".."))).not.toContainEqual(
					expect.stringContaining("fishcut-backup"),
				);
				expect(existsSync(join(dataDir, "capcut-drafts"))).toBe(false);
			} finally {
				await server.stop(true);
				rmSync(dataDir, { recursive: true, force: true });
			}
		},
	);

	maybe(
		"a dry run checks the target and writes nothing, without a daemon (#1516)",
		async () => {
			const dataDir = realpathSync(mkdtempSync(join("/tmp", "fc-cover-dry.")));
			try {
				const out = fresh("dry");
				const r = await runCoverSet(
					basic,
					{ image: picture },
					{
						out,
						inPlace: false,
						dryRun: true,
						cwd: temp,
						history: { dataDir },
					},
				);
				expect(r).toMatchObject({
					dry_run: true,
					mode: "new",
					target: out,
					backup: null,
					verified: false,
				});
				expect(existsSync(out)).toBe(false);
				// no daemon was asked or started for it
				expect(readdirSync(dataDir)).toEqual([]);
				// the target is checked as a write would check it
				const taken = fresh("taken");
				mkdirSync(taken);
				writeFileSync(join(taken, "x.txt"), "mine");
				const refused = await runCoverSet(
					basic,
					{ image: picture },
					{
						out: taken,
						inPlace: false,
						dryRun: true,
						cwd: temp,
						history: { dataDir },
					},
				).catch((e: unknown) => e);
				expect((refused as CliFailure).error.code).toBe("conflict");
			} finally {
				rmSync(dataDir, { recursive: true, force: true });
			}
		},
	);

	// 9f05f9ff1: resolve the entire chain for both dry run and actual write.
	for (const depth of [1, 3]) {
		maybe(
			`cover dry run and write agree through ${depth} symbolic links`,
			async () => {
				const draft = join(temp, `fishcut-test-cover-real-${n++}`);
				cpSync(basic, draft, { recursive: true });
				const links = fresh("links");
				mkdirSync(links);
				let link = draft;
				const names = [];
				for (let i = 0; i < depth; i++) {
					const name = `fishcut-test-cover-link-${i}`;
					const path = join(links, name);
					symlinkSync(link, path);
					link = path;
					names.push(name);
				}
				const real = realpathSync(draft);
				const dry = JSON.parse(
					(
						await cli([
							"cover",
							"set",
							link,
							"--image",
							picture,
							"--dry-run",
							"--json",
						])
					).out,
				);
				const r = await cli([
					"cover",
					"set",
					link,
					"--image",
					picture,
					"--json",
				]);
				expect(r.err).toBe("");
				const done = JSON.parse(r.out);
				expect(done).toMatchObject({
					mode: "in-place",
					target: real,
					verified: true,
				});
				expect(dry).toMatchObject({
					mode: "in-place",
					target: real,
					dry_run: true,
				});
				expect(existsSync(join(draft, "draft_cover.jpg"))).toBe(true);
				expect(lstatSync(link).isSymbolicLink()).toBe(true);
				expect(readdirSync(links).sort()).toEqual(names);
				expect(
					readdirSync(temp).filter(
						(f) =>
							f.includes("fishcut-test-cover-real") && f.includes("backup"),
					),
				).toEqual([]);
			},
		);
	}
});
