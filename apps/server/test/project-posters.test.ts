// 프로젝트 포스터 (#1957): `GET /api/projects/:id/poster` answers one real frame of the committed document, drawn by
// the export's renderer on the daemon's poster lane and kept in the data folder. It sits behind the port's checks like
// the media route, a new committed state (also the same revision number after a restart) draws a new picture and keeps
// only that one, an empty document, a blank frame or an unreadable file answer 200 `poster: false` with the reason (the
// card keeps its frame poster, and the browser logs no failed load), and a CapCut draft project is drawn from the daemon's working copy without a byte written in its draft
// folder. The draws need the Electron binary and the pinned ffmpeg (skipped without them, as the export tests are).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	mediaByStat,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	hashDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import { findElectron } from "../src/export/electron.ts";
import { colourSpread } from "../src/export/poster.ts";
import type { Project } from "../src/project.ts";
import { ProjectPosters, posterKey } from "../src/project-posters.ts";

let electron: string | undefined;
try {
	electron = findElectron();
} catch (e) {
	// FISHCUT_E2E_REQUIRE=1 (the Proof): a missing program fails the run instead of skipping it
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	electron = undefined;
}
const canDraw = electron !== undefined && existsSync(FFMPEG);
const SLOW = 90_000;

const kinds = createDefaultKinds();
let root: string;
let daemon: Daemon;
let token = "";
let clipA: string;
let clipB: string;

type Answer = {
	status: number;
	// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
	body: any;
	bytes?: Uint8Array;
	headers: Headers;
};

const sha = (bytes: Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

/** A 2 s, 270x480, 30 fps H.264 test picture in one hue. */
function clip(out: string, hue: number): string {
	return ffmpeg(out, [
		"-f",
		"lavfi",
		"-i",
		`testsrc2=size=270x480:rate=30:duration=2,hue=h=${hue},format=yuv420p`,
		"-c:v",
		"libx264",
		"-bf",
		"0",
	]);
}

/** A project folder with one clip (`media/clip.mp4`) on a visual track from `at_us` to the end at 2 s. */
function clipProject(
	dir: string,
	source: string,
	o: { at_us?: number; name?: string; missing?: boolean } = {},
): VideoDocument {
	mkdirSync(join(dir, "media"), { recursive: true });
	const file = join(dir, "media/clip.mp4");
	if (!o.missing) cpSync(source, file);
	const bytes = readFileSync(source);
	const at = o.at_us ?? 0;
	const doc: VideoDocument = {
		...createDocument({
			name: o.name ?? "poster test",
			canvas: { width: 270, height: 480, fps: { num: 30, den: 1 } },
		}),
		assets: [
			createAsset(kinds, {
				id: "clip",
				kind: "video",
				name: "clip.mp4",
				source: {
					root: "project",
					path: "media/clip.mp4",
					sha256: sha(bytes),
					bytes: bytes.length,
				},
				props: {
					duration_us: 2_000_000,
					width: 270,
					height: 480,
					has_audio: false,
				},
			}),
		],
		tracks: [
			createTrack({
				id: "trk-video",
				type: "visual",
				name: "영상",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "seg-clip",
						kind: "video",
						asset_id: "clip",
						at_us: at,
						duration_us: 2_000_000 - at,
						source: { in_us: at, out_us: 2_000_000 },
						props: {},
					}),
				],
			}),
		],
	};
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return doc;
}

function startDaemon(): void {
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: join(root, "web"),
		gitSha: "test",
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
}

async function port(
	path: string,
	headers: Record<string, string> = {},
): Promise<Answer> {
	const r = await fetch(`${daemon.url}${path}`, {
		headers: { authorization: `Bearer ${token}`, ...headers },
	});
	return read(r);
}

async function read(r: Response): Promise<Answer> {
	const type = r.headers.get("content-type") ?? "";
	if (type.startsWith("image/"))
		return {
			status: r.status,
			body: null,
			bytes: new Uint8Array(await r.arrayBuffer()),
			headers: r.headers,
		};
	return { status: r.status, body: await r.json(), headers: r.headers };
}

async function open(dir: string): Promise<{ id: string; poster_url: string }> {
	const r = await fetch(`${daemon.url}/api/projects/open`, {
		method: "POST",
		headers: { authorization: `Bearer ${token}` },
		body: JSON.stringify({ path: dir }),
	});
	const body = (await r.json()) as {
		project: { id: string; poster_url: string };
	};
	return body.project;
}

/** Asks for the poster until the daemon stops answering 202 (drawing). */
async function untilDrawn(path: string): Promise<Answer> {
	const deadline = Date.now() + 60_000;
	for (;;) {
		const a = await port(path);
		if (a.status !== 202) return a;
		expect(a.body).toMatchObject({ ready: false });
		expect(a.body.retry_ms).toBe(500);
		if (Date.now() > deadline) throw new Error(`${path} still drawing`);
		await Bun.sleep(100);
	}
}

/** Every file under `dir` with its size and modification time (what a write would change). */
function tree(dir: string): string[] {
	return (readdirSync(dir, { recursive: true }) as string[])
		.map((rel) => {
			const s = statSync(join(dir, rel));
			return `${rel} ${s.isDirectory() ? "dir" : `${s.size} ${s.mtimeMs}`}`;
		})
		.sort();
}

const postersOf = (projectDir: string) =>
	join(root, "data/cache/posters", posterKey(projectDir));

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-posters.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	mkdirSync(join(root, "clips"), { recursive: true });
	writeFileSync(join(root, "clips/stand-in.bin"), "not a picture");
	if (existsSync(FFMPEG)) {
		clipA = clip(join(root, "clips/a.mp4"), 0);
		clipB = clip(join(root, "clips/b.mp4"), 180);
	}
	startDaemon();
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("GET /api/projects/:id/poster", () => {
	test("sits behind the port's checks like the media route", async () => {
		const dir = join(root, "access");
		clipProject(dir, join(root, "clips/stand-in.bin"), { missing: true });
		const p = await open(dir);
		expect(p.poster_url).toStartWith(`/api/projects/${p.id}/poster?base=`);
		const bare = await fetch(`${daemon.url}${p.poster_url}`);
		expect(bare.status).toBe(401);
		const foreign = await port(p.poster_url, { origin: "http://evil.example" });
		expect(foreign.status).toBe(403);
		expect(foreign.body.error.code).toBe("forbidden_origin");
		const crossSite = await port(p.poster_url, {
			"sec-fetch-site": "cross-site",
		});
		expect(crossSite.status).toBe(403);
		// a window session (the launch address's cookie) gets the same answer as the token
		const launch = await fetch(daemon.launchUrl, { redirect: "manual" });
		const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		const windowAnswer = await read(
			await fetch(`${daemon.url}${p.poster_url}`, { headers: { cookie } }),
		);
		expect(windowAnswer.status).toBe(200);
		// the project's file is missing: nothing to draw, answered at once, no job and no folder
		expect(windowAnswer.body).toMatchObject({
			ok: true,
			poster: false,
			reason: "unreadable",
		});
		expect(existsSync(postersOf(dir))).toBe(false);
	});

	test("a legacy frame rate keeps the dashboard card available while its editor recovers", async () => {
		const dir = join(root, "legacy-rate");
		const doc = clipProject(dir, join(root, "clips/stand-in.bin"));
		writeFileSync(
			join(dir, "document.json"),
			JSON.stringify({
				...doc,
				canvas: { ...doc.canvas, fps: { num: 1_000_001, den: 1 } },
			}),
		);
		const p = await open(dir);
		const response = await port(p.poster_url);
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({
			ok: true,
			poster: false,
			reason: "failed",
		});
	});

	test("an empty document has no poster: `poster: false` (empty), nothing drawn", async () => {
		const dir = join(root, "empty");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "document.json"),
			serializeDocument(createDocument({ name: "빈 문서" })),
		);
		const p = await open(dir);
		const a = await port(p.poster_url);
		expect(a.status).toBe(200);
		expect(a.body).toMatchObject({ ok: true, poster: false, reason: "empty" });
		expect(existsSync(postersOf(dir))).toBe(false);
	});

	test.skipIf(!canDraw)(
		"draws the committed document once as a JPEG in the data folder; the project folder is not written",
		async () => {
			const dir = join(root, "drawn");
			const doc = clipProject(dir, clipA);
			const p = await open(dir);
			const before = tree(dir);
			const first = await port(p.poster_url);
			expect(first.status).toBe(202);
			const t0 = performance.now();
			const a = await untilDrawn(p.poster_url);
			console.log(`poster drawn in ${Math.round(performance.now() - t0)} ms`);
			expect(a.status).toBe(200);
			expect(a.headers.get("content-type")).toBe("image/jpeg");
			expect(a.headers.get("content-security-policy")).toContain("sandbox");
			expect(a.headers.get("cache-control")).toBe(
				"private, max-age=31536000, immutable",
			);
			expect([...(a.bytes ?? []).slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
			// keyed by the document's hash, in the data folder; nothing new in the project folder
			const file = join(postersOf(dir), `${hashDocument(doc)}.jpg`);
			expect(readFileSync(file)).toEqual(Buffer.from(a.bytes ?? []));
			expect(readdirSync(postersOf(dir))).toEqual([`${hashDocument(doc)}.jpg`]);
			expect(tree(dir)).toEqual(before);
			// asked again: the same picture, no new draw
			const again = await port(p.poster_url);
			expect(again.status).toBe(200);
			expect(sha(again.bytes ?? new Uint8Array())).toBe(
				sha(a.bytes ?? new Uint8Array()),
			);
			// the frame drawn is a real picture, not one flat colour
			const rgb = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-i",
				file,
				"-vf",
				"scale=90:160,format=rgb24",
				"-f",
				"rawvideo",
				"pipe:1",
			]).stdout;
			expect(colourSpread(new Uint8Array(rgb))).toBeGreaterThan(50);
		},
		SLOW,
	);

	// #2475: the direct FFmpeg path planned the frame without a text layouter, so a frame with words had no poster at all
	test.skipIf(!canDraw)(
		"a frame with text over a full-canvas video is drawn, with its words",
		async () => {
			const plain = join(root, "plain-frame");
			const worded = join(root, "text-frame");
			clipProject(plain, clipA);
			const doc = clipProject(worded, clipA);
			const text = createAsset(kinds, {
				id: "words",
				kind: "text",
				props: { text: "글자가 있는 프레임", font_size: 60, color: "#ffffff" },
			});
			writeFileSync(
				join(worded, "document.json"),
				serializeDocument({
					...doc,
					assets: [...doc.assets, text],
					tracks: [
						...doc.tracks,
						createTrack({
							id: "trk-text",
							type: "visual",
							name: "글자",
							layer: 1,
							segments: [
								createSegment(kinds, {
									id: "seg-words",
									kind: "text",
									asset_id: "words",
									at_us: 0,
									duration_us: 2_000_000,
								}),
							],
						}),
					],
				}),
			);
			const a = await untilDrawn((await open(plain)).poster_url);
			const b = await untilDrawn((await open(worded)).poster_url);
			expect(b.body).toBeNull();
			expect(b.headers.get("content-type")).toBe("image/jpeg");
			expect(sha(b.bytes ?? new Uint8Array())).not.toBe(
				sha(a.bytes ?? new Uint8Array()),
			);
		},
		SLOW,
	);

	test.skipIf(!canDraw)(
		"a new committed state draws a new picture and keeps only that one",
		async () => {
			const dir = join(root, "edited");
			clipProject(dir, clipA);
			const p = await open(dir);
			const a = await untilDrawn(p.poster_url);
			expect(a.status).toBe(200);
			const edit = await fetch(`${daemon.url}/api/projects/${p.id}/apply`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}` },
				body: JSON.stringify({
					commands: [
						{
							type: "segment.set_transform",
							params: { segment_id: "seg-clip", props: { opacity: 0.3 } },
						},
					],
					label: "투명도",
				}),
			});
			expect(edit.status).toBe(200);
			const summary = (await port(`/api/projects/${p.id}`)).body as {
				project: { poster_url: string };
			};
			// the address changes with the committed state, so a card asks again
			expect(summary.project.poster_url).not.toBe(p.poster_url);
			const pending = await port(summary.project.poster_url);
			expect(pending.status).toBe(202);
			const b = await untilDrawn(summary.project.poster_url);
			expect(b.status).toBe(200);
			expect(sha(b.bytes ?? new Uint8Array())).not.toBe(
				sha(a.bytes ?? new Uint8Array()),
			);
			const committed = daemon.projects.get(p.id).history.committedDoc;
			expect(readdirSync(postersOf(dir))).toEqual([
				`${hashDocument(committed)}.jpg`,
			]);
		},
		SLOW,
	);

	test.skipIf(!canDraw)(
		"after a restart the same revision number of another document is drawn again, not answered with the old picture",
		async () => {
			const dir = join(root, "restarted");
			clipProject(dir, clipA);
			const p = await open(dir);
			const old = await untilDrawn(p.poster_url);
			expect(old.status).toBe(200);
			expect(p.poster_url).toEndWith("%230"); // revision 0
			await daemon.stop();
			// another document under the same folder while no daemon runs (another hue)
			clipProject(dir, clipB);
			startDaemon();
			const q = await open(dir);
			expect(q.poster_url).toEndWith("%230"); // revision 0 again
			const first = await port(q.poster_url);
			expect(first.status).toBe(202);
			const fresh = await untilDrawn(q.poster_url);
			expect(fresh.status).toBe(200);
			expect(sha(fresh.bytes ?? new Uint8Array())).not.toBe(
				sha(old.bytes ?? new Uint8Array()),
			);
			expect(readdirSync(postersOf(dir)).length).toBe(1);
		},
		SLOW,
	);

	test.skipIf(!canDraw)(
		"a frame of one flat colour at that moment has no poster: `poster: false` (blank), no picture kept",
		async () => {
			const dir = join(root, "blank");
			// the clip starts at 1.5 s: at 40% (0.8 s) nothing is drawn but the background
			clipProject(dir, clipA, { at_us: 1_500_000 });
			const p = await open(dir);
			const a = await untilDrawn(p.poster_url);
			expect(a.status).toBe(200);
			expect(a.body).toMatchObject({
				ok: true,
				poster: false,
				reason: "blank",
			});
			expect(readdirSync(postersOf(dir))).toEqual([]);
			// remembered for this document state: no second draw
			expect((await port(p.poster_url)).body).toMatchObject({ poster: false });
		},
		SLOW,
	);
});

describe("a CapCut draft project", () => {
	test.skipIf(!canDraw)(
		"is drawn from the daemon's working copy; its draft folder and its project folder are not written",
		async () => {
			// the synthetic draft (all values plainly fake) with real pictures under its fake clip names
			const media = join(root, "draft-media");
			mkdirSync(media, { recursive: true });
			cpSync(clipA, join(media, "fake-clip-1.mp4"));
			cpSync(clipB, join(media, "fake-clip-2.mp4"));
			writeFileSync(join(media, "fake-music.mp3"), "fake bytes");
			const src = join(root, "draft-src");
			for (const [rel, text] of Object.entries(syntheticDrafts())) {
				const file = join(src, rel);
				mkdirSync(join(file, ".."), { recursive: true });
				writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
			}
			const draft = join(root, "drafts", "fishcut-test-poster");
			cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
			const folder = readDraftFolder(draft);
			const { doc } = draftToDocument(folder, {
				media: mediaByStat,
				cache: thisMacCache(),
			});
			const plain = JSON.parse(JSON.stringify(doc)) as VideoDocument;
			const dir = join(root, "draft-project");
			startDraftProject(dir, {
				draft,
				source: folder,
				doc: { ...plain, id: crypto.randomUUID() },
				documentId: plain.id,
			});
			const p = await open(dir);
			expect(daemon.projects.get(p.id).isDraft).toBe(true);
			const draftBefore = tree(draft);
			const projectBefore = tree(dir);
			const a = await untilDrawn(p.poster_url);
			// drawn, or refused for what the renderer cannot read; either way only the data folder may change
			expect(a.status).toBe(200);
			if (a.bytes)
				expect(
					readdirSync(postersOf(dir)).filter((f) => f.endsWith(".jpg")),
				).toHaveLength(1);
			else console.log(`draft project poster: ${JSON.stringify(a.body)}`);
			expect(tree(draft)).toEqual(draftBefore);
			expect(tree(dir)).toEqual(projectBefore);
			expect(
				relative(join(root, "data"), postersOf(dir)).startsWith(".."),
			).toBe(false);
		},
		SLOW,
	);
});

describe("what the poster frame shows (review of #1957)", () => {
	test.skipIf(!canDraw)(
		"a missing file or font at another moment does not stop the poster; only that moment's clip is prepared",
		async () => {
			const dir = join(root, "elsewhere");
			const base = clipProject(dir, clipA);
			// 4 s long: the poster moment (1.6 s) shows the clip only; a missing clip and a text in a font this Mac does
			// not have come later
			const doc: VideoDocument = {
				...base,
				assets: [
					...base.assets,
					createAsset(kinds, {
						id: "gone",
						kind: "video",
						name: "gone.mp4",
						source: {
							root: "project",
							path: "media/gone.mp4",
							sha256: "0".repeat(64),
							bytes: 1,
						},
						props: {
							duration_us: 2_000_000,
							width: 270,
							height: 480,
							has_audio: false,
						},
					}),
					createAsset(kinds, {
						id: "late-text",
						kind: "text",
						props: { text: "나중 글자", font_family: "AbsentPosterFont" },
					}),
				],
				tracks: [
					...base.tracks,
					createTrack({
						id: "trk-late",
						type: "visual",
						name: "뒤 영상",
						layer: 1,
						segments: [
							createSegment(kinds, {
								id: "seg-gone",
								kind: "video",
								asset_id: "gone",
								at_us: 2_000_000,
								duration_us: 2_000_000,
								source: { in_us: 0, out_us: 2_000_000 },
								props: {},
							}),
						],
					}),
					createTrack({
						id: "trk-text",
						type: "visual",
						name: "글자",
						layer: 2,
						segments: [
							createSegment(kinds, {
								id: "seg-late-text",
								kind: "text",
								asset_id: "late-text",
								at_us: 3_000_000,
								duration_us: 1_000_000,
							}),
						],
					}),
				],
			};
			writeFileSync(join(dir, "document.json"), serializeDocument(doc));
			const p = await open(dir);
			const a = await untilDrawn(p.poster_url);
			expect(a.status).toBe(200);
			expect(a.headers.get("content-type")).toBe("image/jpeg");
			expect(readdirSync(postersOf(dir))).toEqual([`${hashDocument(doc)}.jpg`]);
		},
		SLOW,
	);

	test("the blank test reads every colour channel: two colours of one brightness and a dim scene are not flat", () => {
		const frame = (pixels: [number, number, number][]) =>
			new Uint8Array(pixels.flat());
		expect(
			colourSpread(
				frame([
					[40, 40, 40],
					[40, 40, 40],
				]),
			),
		).toBe(0);
		// about the same luma (~92), different colours
		expect(
			colourSpread(
				frame([
					[200, 50, 50],
					[50, 121, 50],
				]),
			),
		).toBe(150);
		// a dim, low-contrast scene: 12..17 in every channel
		expect(
			colourSpread(
				frame([
					[12, 12, 12],
					[17, 17, 17],
					[14, 15, 16],
				]),
			),
		).toBe(5);
		expect(colourSpread(new Uint8Array())).toBe(0);
	});

	test.skipIf(!canDraw)(
		"a dark, low-contrast clip gets its poster (not judged blank)",
		async () => {
			const dark = ffmpeg(join(root, "clips/dark.mp4"), [
				"-f",
				"lavfi",
				"-i",
				"nullsrc=size=270x480:rate=30:duration=2,geq=lum='28+mod(X\\,6)':cb=128:cr=128,format=yuv420p",
				"-c:v",
				"libx264",
				"-qp",
				"0",
				"-bf",
				"0",
			]);
			const dir = join(root, "dark");
			clipProject(dir, dark);
			const p = await open(dir);
			const a = await untilDrawn(p.poster_url);
			expect(a.status).toBe(200);
			expect(a.headers.get("content-type")).toBe("image/jpeg");
		},
		SLOW,
	);
});

/** The poster lane on its own, with the stand-in worker (fixtures/poster-stand-in-worker.ts): exact timing, no Electron
 *  run (the lane still checks that a renderer is there before it starts a worker, so these skip without one too). */
describe("the poster lane (review of #1957)", () => {
	const STAND_IN = join(
		import.meta.dir,
		"fixtures",
		"poster-stand-in-worker.ts",
	);
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	async function until<T>(
		what: string,
		get: () => T | undefined | false,
		ms = 10_000,
	): Promise<T> {
		const deadline = Date.now() + ms;
		for (;;) {
			const v = get();
			if (v) return v;
			if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
			await Bun.sleep(20);
		}
	}
	/** Pids of the stand-in workers that started in `data`, by job id. */
	const started = (data: string) =>
		Object.fromEntries(
			readdirSync(data)
				.filter((f) => f.startsWith("started-"))
				.map((f) => [f.slice(8), Number(readFileSync(join(data, f), "utf8"))]),
		) as Record<string, number>;
	/** A project as the lane reads it: its folder and its committed document, which `set` replaces (one commit). */
	function project(dir: string, doc: VideoDocument) {
		const p = {
			id: crypto.randomUUID(),
			dir,
			revision: 0,
			history: { committedDoc: doc },
			set(next: VideoDocument) {
				p.history.committedDoc = next;
				p.revision += 1;
			},
		};
		return p as typeof p & Project;
	}
	const named = (doc: VideoDocument, name: string): VideoDocument => ({
		...doc,
		name,
	});
	const lanes: ProjectPosters[] = [];
	// a test that fails half way still leaves no stand-in worker running
	afterAll(() => {
		for (const l of lanes) l.stop();
	});
	function lane(name: string, timeLimitMs?: number) {
		const data = join(root, "lanes", name);
		mkdirSync(data, { recursive: true });
		const posters = new ProjectPosters(data, {
			worker: STAND_IN,
			...(timeLimitMs ? { timeLimitMs } : {}),
		});
		lanes.push(posters);
		return { data, posters };
	}

	test.skipIf(!canDraw)(
		"a draw that takes longer than the time limit is stopped and remembered as failed; the next draw runs",
		async () => {
			const { data, posters } = lane("limit", 400);
			const dir = join(root, "lane-limit-a");
			const a = project(dir, named(clipProject(dir, clipA), "hang"));
			expect(posters.state(a).status).toBe("pending");
			const pid = await until(
				"hung worker",
				() => Object.values(started(data))[0],
			);
			const none = await until("time limit", () => {
				const s = posters.state(a);
				return s.status === "none" && s;
			});
			expect(none).toMatchObject({ reason: "failed" });
			expect(none.status === "none" && none.message).toContain("longer than");
			await until("hung worker gone", () => !alive(pid), 5000);
			// remembered for that state: asked again, no second draw
			expect(posters.state(a).status).toBe("none");
			expect(Object.keys(started(data))).toHaveLength(1);
			// the lane is free for the next card, and a finished job is not kept in its list
			const dir2 = join(root, "lane-limit-b");
			const b = project(dir2, named(clipProject(dir2, clipA), "quick"));
			expect(posters.state(b).status).toBe("pending");
			await until("next draw", () => posters.state(b).status === "ready");
			expect(posters.jobs()).toEqual([]);
			posters.stop();
		},
		30_000,
	);

	test.skipIf(!canDraw)(
		"a draw of a state that is no longer current leaves nothing; a newer state stops the older state's draw",
		async () => {
			const { data, posters } = lane("stale");
			const dir = join(root, "lane-stale");
			const docA = named(clipProject(dir, clipA), "quick");
			const p = project(dir, docA);
			const folder = join(data, "cache/posters", posterKey(dir));
			expect(posters.state(p).status).toBe("pending");
			const ready = await until("A drawn", () => {
				const s = posters.state(p);
				return s.status === "ready" && s;
			});
			const fileA = join(folder, `${hashDocument(docA)}.jpg`);
			expect(ready.status === "ready" && ready.file).toBe(fileA);
			// edit -> B is drawn slowly; undo back to A before B ends: A's picture is shown, and B's end changes nothing
			const docB = named(docA, "slow:800");
			p.set(docB);
			expect(posters.state(p).status).toBe("pending");
			p.set(docA);
			expect(posters.state(p)).toMatchObject({ status: "ready", file: fileA });
			await until("B ended", () => posters.jobs().length === 0);
			expect(readdirSync(folder)).toEqual([`${hashDocument(docA)}.jpg`]);
			expect(posters.state(p)).toMatchObject({ status: "ready", file: fileA });
			// edit -> C hangs; edit again -> D: C's worker is stopped, D is drawn and kept alone
			p.set(named(docA, "hang"));
			expect(posters.state(p).status).toBe("pending");
			const before = Object.keys(started(data)).length;
			const pidC = await until(
				"C started",
				() =>
					Object.keys(started(data)).length > before &&
					(Object.values(started(data)).find((pid) => alive(pid)) as number),
			);
			const docD = named(docA, "quick again");
			p.set(docD);
			expect(posters.state(p).status).toBe("pending");
			await until("C stopped", () => !alive(pidC), 5000);
			await until("D drawn", () => posters.state(p).status === "ready");
			expect(readdirSync(folder)).toEqual([`${hashDocument(docD)}.jpg`]);
			expect(posters.jobs()).toEqual([]);
			posters.stop();
		},
		30_000,
	);

	test.skipIf(!canDraw)(
		"stop ends the running draw promptly and the queued draws never start",
		async () => {
			const { data, posters } = lane("stop");
			const dirX = join(root, "lane-stop-x");
			const dirY = join(root, "lane-stop-y");
			const x = project(dirX, named(clipProject(dirX, clipA), "hang"));
			const y = project(dirY, named(clipProject(dirY, clipA), "quick"));
			expect(posters.state(x).status).toBe("pending");
			expect(posters.state(y).status).toBe("pending");
			const pid = await until(
				"X started",
				() => Object.values(started(data))[0],
			);
			const t0 = Date.now();
			posters.stop();
			await until("X stopped", () => !alive(pid), 5000);
			expect(Date.now() - t0).toBeLessThan(5000);
			await until("jobs ended", () => posters.jobs().length === 0, 5000);
			await Bun.sleep(500);
			// Y never started a worker, and nothing new starts after the stop
			expect(Object.keys(started(data))).toHaveLength(1);
			const dirZ = join(root, "lane-stop-z");
			const z = project(dirZ, named(clipProject(dirZ, clipA), "quick"));
			expect(posters.state(z)).toMatchObject({
				status: "none",
				reason: "failed",
			});
			await Bun.sleep(300);
			expect(Object.keys(started(data))).toHaveLength(1);
			expect(readdirSync(join(data, "cache/posters", posterKey(dirY)))).toEqual(
				[],
			);
		},
		30_000,
	);

	test.skipIf(!canDraw)(
		"a newer queued card starts before an older card after the current draw",
		async () => {
			const { data, posters } = lane("priority");
			const x = project(
				join(root, "lane-priority-x"),
				named(clipProject(join(root, "lane-priority-x"), clipA), "slow:300"),
			);
			// each draw is slow enough for the polls below to see it running alone (at once, the next has started too)
			const y = project(
				join(root, "lane-priority-y"),
				named(clipProject(join(root, "lane-priority-y"), clipA), "slow:300"),
			);
			const z = project(
				join(root, "lane-priority-z"),
				named(clipProject(join(root, "lane-priority-z"), clipA), "slow:300"),
			);
			posters.state(x);
			await until(
				"first worker",
				() => Object.keys(started(data)).length === 1,
			);
			posters.state(y);
			const oldJob = posters.jobs().find((job) => job.project_id === y.id);
			posters.state(z);
			const newJob = posters.jobs().find((job) => job.project_id === z.id);
			if (!oldJob || !newJob)
				throw new Error("queued poster jobs were not recorded");
			await until(
				"newer worker",
				() => Object.keys(started(data)).length === 2,
				SLOW,
			);
			expect(started(data)).toHaveProperty(newJob.id);
			expect(started(data)).not.toHaveProperty(oldJob.id);
			posters.stop();
		},
		SLOW,
	);

	test.skipIf(!canDraw)(
		"a picture that cannot be kept is remembered as failed, not thrown out of the lane",
		async () => {
			const { posters } = lane("keep");
			const dir = join(root, "lane-keep");
			const doc = named(clipProject(dir, clipA), "slow:300");
			const p = project(dir, doc);
			const thrown: unknown[] = [];
			const onRejection = (e: unknown) => thrown.push(e);
			process.on("unhandledRejection", onRejection);
			try {
				expect(posters.state(p).status).toBe("pending");
				// the place of the picture is taken by a folder that is not empty: the rename fails
				const target = join(
					root,
					"lanes/keep/cache/posters",
					posterKey(dir),
					`${hashDocument(doc)}.jpg`,
				);
				mkdirSync(join(target, "inside"), { recursive: true });
				await until("draw ended", () => posters.jobs().length === 0);
				await Bun.sleep(50);
				rmSync(target, { recursive: true, force: true });
				expect(posters.state(p)).toMatchObject({
					status: "none",
					reason: "failed",
				});
				const s = posters.state(p);
				expect(s.status === "none" && s.message).toContain("could not be kept");
				expect(thrown).toEqual([]);
			} finally {
				process.off("unhandledRejection", onRejection);
				posters.stop();
			}
		},
		30_000,
	);
});
