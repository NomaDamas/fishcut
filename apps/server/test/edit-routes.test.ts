// The editing routes the screen uses (edit-routes.ts) against an in-process daemon over its Unix socket: a
// gesture of many updates is one history entry, cancel and idle leave none, and an imported file becomes a
// asset that `segment.add` places (video, image, audio).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { hashDocument } from "../../../scripts/proof/e2e/document-hash.ts";
import { Daemon } from "../src/daemon.ts";
import { editRoute } from "../src/edit-routes.ts";
import { playableVisual } from "../src/export/export.ts";
import {
	placeImported,
	prepareMediaImport,
	publishImported,
} from "../src/import-file.ts";
import { hashFile } from "../src/media-cache.ts";
import type { RouteContext } from "../src/routes.ts";

const REPO = resolve(import.meta.dir, "../../..");
const CLIP = join(REPO, "scripts/proof/bench/compositor/fixtures/clip-a.mp4");

let root: string;
let daemon: Daemon;
let projectId: string;
let projectDir: string;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };

async function call(
	path: string,
	body?: unknown,
	init: RequestInit = {},
): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined && !init.body ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		...init,
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}
const p = (rest: string) => `/api/projects/${projectId}${rest}`;
const doc = async () => (await call(p(""))).body.doc;
const summary = async () => (await call(p(""))).body.project;

function makeFile(name: string, args: string[]): string {
	const out = join(root, name);
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${name}: ${r.stderr}`);
	return out;
}

beforeAll(async () => {
	root = mkdtempSync(join("/tmp", "fc-edit."));
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectDir = join(root, "proj");
	const opened = await call("/api/projects/open", {
		path: projectDir,
		create: true,
		name: "edit routes",
	});
	projectId = opened.body.project.id;
	const setup = await call(p("/apply"), {
		commands: [
			{ type: "track.add", params: { id: "v1", type: "visual" } },
			{ type: "track.add", params: { id: "v2", type: "visual" } },
			{ type: "track.add", params: { id: "a1", type: "audio" } },
			{
				type: "segment.add",
				params: {
					track_id: "v1",
					id: "card",
					asset: { id: "t", kind: "text", props: { text: "card" } },
					at_us: 0,
					duration_us: 1_000_000,
				},
			},
		],
	});
	expect(setup.status).toBe(200);
});

afterAll(async () => {
	await daemon?.stop();
	rmSync(root, { recursive: true, force: true });
});

// covers(command): segment-move, undo-drag-one-entry, undo-redo
describe("gestures over HTTP", () => {
	test("a drag of many updates is one entry; undo returns the starting hash, redo the dragged one", async () => {
		const start = hashDocument(await doc());
		const before = (await summary()).undo.length;
		const begin = await call(p("/gesture/begin"), { label: "Move clip" });
		expect(begin.status).toBe(200);
		const id = begin.body.gesture_id;
		for (const at of [100_000, 200_000, 300_000, 400_000]) {
			const u = await call(p("/gesture/update"), {
				gesture_id: id,
				commands: {
					type: "segment.move",
					params: { segment_id: "card", at_us: at, track_id: "v2" },
				},
			});
			expect(u.body.accepted).toBe(true);
			expect(u.body.changed_ids).toContain("card");
		}
		// the document shows the gesture while it is open, nothing is recorded yet
		const mid = await doc();
		expect(
			mid.tracks.find((t: { id: string }) => t.id === "v2").segments[0].at_us,
		).toBe(400_000);
		expect((await summary()).undo.length).toBe(before);
		expect((await summary()).gesture.id).toBe(id);

		const c = await call(p("/gesture/commit"), { gesture_id: id });
		expect(c.body.entry.label).toBe("Move clip");
		expect(c.body.entry.commands).toEqual(["segment.move"]);
		const after = hashDocument(await doc());
		expect((await summary()).undo.length).toBe(before + 1);
		const saved = JSON.parse(
			readFileSync(join(projectDir, "document.json"), "utf8"),
		);
		expect(hashDocument(saved)).toBe(after);

		await call(p("/undo"), {});
		expect(hashDocument(await doc())).toBe(start);
		await call(p("/redo"), {});
		expect(hashDocument(await doc())).toBe(after);
		await call(p("/undo"), {});
	});

	test("a rejected update keeps the last good state; cancel leaves no entry and the starting document", async () => {
		const start = hashDocument(await doc());
		const before = (await summary()).undo.length;
		const id = (await call(p("/gesture/begin"), {})).body.gesture_id;
		const good = await call(p("/gesture/update"), {
			gesture_id: id,
			commands: {
				type: "segment.move",
				params: { segment_id: "card", at_us: 500_000 },
			},
		});
		expect(good.body.accepted).toBe(true);
		const bad = await call(p("/gesture/update"), {
			gesture_id: id,
			commands: {
				type: "segment.move",
				params: { segment_id: "card", at_us: -5 },
			},
		});
		expect(bad.status).toBe(200);
		expect(bad.body.accepted).toBe(false);
		expect(bad.body.errors.length).toBeGreaterThan(0);
		const card = (await doc()).tracks[0].segments[0];
		expect(card.at_us).toBe(500_000);

		// a plain edit while the gesture is open is refused as busy (retryable)
		const busy = await call(p("/apply"), {
			commands: { type: "track.add", params: { type: "audio" } },
		});
		expect(busy.status).toBe(409);
		expect(busy.body.error.code).toBe("history_busy");
		expect(busy.body.error.retryable).toBe(true);

		await call(p("/gesture/cancel"), { gesture_id: id });
		expect(hashDocument(await doc())).toBe(start);
		expect((await summary()).undo.length).toBe(before);
		const gone = await call(p("/gesture/commit"), { gesture_id: id });
		expect(gone.status).toBe(409);
		expect(gone.body.error.code).toBe("gesture_not_open");
	});

	test("a gesture nobody finishes is cancelled after the idle time, so the CLI is not blocked", async () => {
		process.env.FISHCUT_GESTURE_IDLE_MS = "150";
		try {
			const start = hashDocument(await doc());
			const id = (await call(p("/gesture/begin"), {})).body.gesture_id;
			await call(p("/gesture/update"), {
				gesture_id: id,
				commands: {
					type: "segment.move",
					params: { segment_id: "card", at_us: 600_000 },
				},
			});
			await Bun.sleep(400);
			expect((await summary()).gesture).toBeNull();
			expect(hashDocument(await doc())).toBe(start);
			const free = await call(p("/apply"), {
				commands: {
					type: "track.add",
					params: { id: "a-free", type: "audio" },
				},
			});
			expect(free.status).toBe(200);
			await call(p("/undo"), {});
		} finally {
			delete process.env.FISHCUT_GESTURE_IDLE_MS;
		}
	});
});

async function upload(file: string, name: string): Promise<Answer> {
	return call(p(`/import?name=${encodeURIComponent(name)}`), undefined, {
		method: "POST",
		body: readFileSync(file),
		headers: { "content-type": "application/octet-stream" },
	});
}

// covers(command): transform-position
describe("amend_entry: a run of arrow-key nudges is one entry", () => {
	const nudge = (x: number, amend?: string) =>
		call(p("/apply"), {
			label: "Nudge",
			commands: {
				type: "segment.set_transform",
				params: { segment_id: "card", props: { x } },
			},
			...(amend ? { amend_entry: amend } : {}),
		});

	// 0d535f252: however many intermediate nudges arrive, one undo returns to the
	// unmodified document; redo restores the final position only.
	test("generated amend sequences are one undoable edit", async () => {
		for (const count of [1, 3, 7]) {
			const initial = hashDocument(await doc());
			const before = (await summary()).undo.length;
			const first = await nudge(0.11);
			const id = first.body.entry.id;
			for (let step = 1; step <= count; step++) {
				const next = await nudge(step / 20, id);
				expect(next.body.entry.id).toBe(id);
			}
			const final = hashDocument(await doc());
			expect((await summary()).undo.length).toBe(before + 1);
			await call(p("/undo"), {});
			expect(hashDocument(await doc())).toBe(initial);
			await call(p("/redo"), {});
			expect(hashDocument(await doc())).toBe(final);
			await call(p("/undo"), {});
		}
	});
	// b1300cb3b: when the caller omits a label the saved history uses the operation's
	// Korean name. A caller's own label survives exactly, regardless of editing route.
	test("generated edit and drag histories keep the supplied or default label", async () => {
		for (const gesture of [false, true])
			for (const label of [undefined, "작은 변경", "custom edit"]) {
				const params = label === undefined ? {} : { label };
				const command = {
					type: "segment.set_transform",
					params: { segment_id: "card", props: { x: 0.137 } },
				};
				let entry: { label: string };
				if (gesture) {
					const begin = await call(p("/gesture/begin"), params);
					const gesture_id = begin.body.gesture_id;
					expect(
						(
							await call(p("/gesture/update"), {
								gesture_id,
								commands: [command],
							})
						).body.accepted,
					).toBe(true);
					entry = (await call(p("/gesture/commit"), { gesture_id })).body.entry;
				} else
					entry = (await call(p("/apply"), { ...params, commands: [command] }))
						.body.entry;
				expect(entry.label).toBe(label ?? (gesture ? "끌기" : "편집"));
				await call(p("/undo"), {});
			}
	});
	test("amend_entry naming the top entry folds into it; one undo goes back past the whole run", async () => {
		const start = hashDocument(await doc());
		const before = (await summary()).undo.length;
		const first = await nudge(0.01);
		expect(first.status).toBe(200);
		const entry = first.body.entry.id;
		const second = await nudge(0.02, entry);
		const third = await nudge(0.03, entry);
		expect(second.body.entry.id).toBe(entry);
		expect(third.body.entry.id).toBe(entry);
		expect((await summary()).undo.length).toBe(before + 1);
		expect((await doc()).tracks[0].segments[0].props.x).toBe(0.03);
		await call(p("/undo"), {});
		expect(hashDocument(await doc())).toBe(start);
		expect((await summary()).undo.length).toBe(before);
	});

	test("an amend_entry that is not the top entry (another edit came between, or an undo) makes a new entry", async () => {
		const before = (await summary()).undo.length;
		const first = await nudge(0.05);
		const entry = first.body.entry.id;
		await call(p("/apply"), {
			label: "Rename",
			commands: {
				type: "text.set_content",
				params: { segment_id: "card", text: "card 2" },
			},
		});
		const late = await nudge(0.06, entry);
		expect(late.body.entry.id).not.toBe(entry);
		expect((await summary()).undo.length).toBe(before + 3);
		await call(p("/undo"), {});
		await call(p("/undo"), {});
		// after undoing `first` too, naming it folds into nothing: the top entry is an older one
		// (the page also ends its run of nudges on undo and redo, so it never names an entry an undo uncovered)
		await call(p("/undo"), {});
		const again = await nudge(0.07, entry);
		expect(again.body.entry.id).not.toBe(entry);
		expect((await summary()).undo.length).toBe(before + 1);
		await call(p("/undo"), {});
		expect((await summary()).undo.length).toBe(before);
	});
});

// covers(command): insert-video, insert-image, insert-audio
describe("media import", () => {
	test("a failed worker import leaves no partial file, and a retry reuses the completed output", async () => {
		const project = join(root, "worker-import");
		const importMedia = prepareMediaImport(project, { dataDir: root });
		const dir = join(project, "media/imported");
		await expect(
			importMedia(join(root, "missing-output"), "result.mp4"),
		).rejects.toThrow();
		expect(readdirSync(dir)).toEqual([]);
		const first = await importMedia(CLIP, "result.mp4");
		expect(first.path).toBe("media/imported/result.mp4");
		expect(await importMedia(CLIP, "result.mp4")).toEqual(first);
		expect(readdirSync(dir)).toEqual(["result.mp4"]);
	});

	test("an uploaded video, image and audio file become assets that one segment.insert batch places (one entry)", async () => {
		const png = makeFile("still.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=64x48",
			"-frames:v",
			"1",
		]);
		const wav = makeFile("tone.wav", ["-f", "lavfi", "-i", "sine=f=440:d=0.5"]);
		const cases: [string, string, string][] = [
			[CLIP, "내 클립.mp4", "video"],
			[png, "still.png", "image"],
			[wav, "tone.wav", "audio"],
		];
		const commands = [];
		for (const [file, name, kind] of cases) {
			const r = await upload(file, name);
			expect(r.status).toBe(200);
			expect(r.body.kind).toBe(kind);
			expect(r.body.asset.source.root).toBe("project");
			expect(existsSync(join(projectDir, r.body.path))).toBe(true);
			commands.push({
				type: "segment.insert",
				params: {
					id: `ins-${kind}`,
					asset: r.body.asset,
					at_us: 2_000_000,
					duration_us: Math.min(r.body.default_duration_us, 1_000_000),
				},
			});
		}
		const before = (await summary()).undo.length;
		const added = await call(p("/apply"), { commands });
		expect(added.status).toBe(200);
		expect(added.body.changed_ids).toEqual(
			expect.arrayContaining(["ins-video", "ins-image", "ins-audio"]),
		);
		expect((await summary()).undo.length).toBe(before + 1);
		const d = await doc();
		type T = {
			id: string;
			type: string;
			main?: unknown;
			segments: { id: string; kind: string; at_us: number }[];
		};
		const holder = (id: string) =>
			(d.tracks as T[]).find((t) => t.segments.some((s) => s.id === id));
		// no track held video yet: the first file made the main track and starts at 0; the picture follows it
		const main = holder("ins-video");
		expect(main?.main).toEqual({ magnet: true });
		expect(main?.segments.map((s) => [s.id, s.at_us])).toEqual([
			["ins-video", 0],
			["ins-image", 1_000_000],
		]);
		expect(holder("ins-audio")?.id).toBe("a1");
		expect(
			holder("ins-audio")?.segments.find((s) => s.id === "ins-audio")?.at_us,
		).toBe(2_000_000);
		// the imported video plays through the media route
		const v = d.assets.find(
			(m: { kind: string; name: string }) => m.kind === "video",
		);
		const media = await fetch(`http://localhost${p(`/media/${v.id}`)}`, {
			unix: daemon.socketPath,
		} as RequestInit);
		expect(media.status).toBe(200);
		expect(media.headers.get("content-type")).toContain("video/");
	});

	test.each(["png", "bmp", "tif", "tiff"])(
		"desktop stills retain original %s bytes and share a browser-readable preview and export source",
		async (ext) => {
			const file = makeFile(`desktop-still.${ext}`, [
				"-f",
				"lavfi",
				"-i",
				"color=c=red:s=16x16",
				"-frames:v",
				"1",
			]);
			const name = `still.${ext.toUpperCase()}`;
			const added = await upload(file, name);
			expect(added.status).toBe(200);
			expect(added.body.kind).toBe("image");
			expect(added.body.metadata).toMatchObject({ width: 16, height: 16 });
			expect(added.body.default_duration_us).toBe(3_000_000);
			const original = join(projectDir, added.body.path);
			expect(readFileSync(original)).toEqual(readFileSync(file));
			const id = `desktop-still-${ext}`;
			const saved = await call(p("/apply"), {
				commands: { type: "asset.add", params: { ...added.body.asset, id } },
			});
			expect(saved.status).toBe(200);
			const response = await fetch(`http://localhost${p(`/media/${id}`)}`, {
				unix: daemon.socketPath,
			} as RequestInit);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe(
				ext === "bmp" ? "image/bmp" : "image/png",
			);
			const visual = await playableVisual(
				{ [id]: { kind: "image", file: original, alpha: false } },
				join(root, "data", "cache", "derived"),
			);
			const playable = visual[id]?.file;
			expect(playable).toBeDefined();
			if (!playable) throw new Error("missing export image");
			expect(readFileSync(playable)).toEqual(
				Buffer.from(await response.arrayBuffer()),
			);
			if (ext.startsWith("tif"))
				expect(readFileSync(playable).subarray(0, 8)).toEqual(
					Buffer.from("89504e470d0a1a0a", "hex"),
				);
			else expect(playable).toBe(original);
		},
	);

	test("a desktop image without a filename extension is recognized from its contents", async () => {
		const file = makeFile("extensionless-source.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=16x16",
			"-frames:v",
			"1",
		]);
		const added = await upload(file, "extensionless-picture");
		expect(added.status).toBe(200);
		expect(added.body.kind).toBe("image");
	});

	// names the desktop list holds for what the importer already took (#2651): each still comes in as what it holds
	test("m4b, caf, amr, ogv, jfif and apng files come in as what they hold", async () => {
		const tone = ["-f", "lavfi", "-i", "sine=f=330:d=0.3"];
		const moving = ["-f", "lavfi", "-i", "testsrc=s=32x32:d=0.3:r=10"];
		const still = [
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=16x16",
			"-frames:v",
			"1",
		];
		const cover = makeFile("cover.png", still);
		// the pinned build has no AMR encoder: the header and 0.4 s of empty 12.2 kbps frames
		const amr = join(root, "call.amr");
		const frame = Buffer.alloc(32);
		frame[0] = 0x3c;
		writeFileSync(
			amr,
			Buffer.concat([Buffer.from("#!AMR\n"), ...Array(20).fill(frame)]),
		);
		const cases = [
			[makeFile("book.m4b", [...tone, "-c:a", "aac", "-f", "ipod"]), "audio"],
			// an audiobook's cover art is a picture stream, not a video
			[
				makeFile("covered.m4b", [
					...tone,
					...["-i", cover, "-map", "0:a", "-map", "1:v"],
					...["-c:a", "aac", "-c:v", "mjpeg"],
					...["-disposition:v", "attached_pic", "-f", "ipod"],
				]),
				"audio",
			],
			[makeFile("memo.caf", [...tone, "-c:a", "pcm_s16le"]), "audio"],
			[amr, "audio"],
			[
				makeFile("clip.ogv", [...moving, "-c:v", "libvpx", "-f", "ogv"]),
				"video",
			],
			[
				makeFile("voice.ogv", [...tone, "-c:a", "libopus", "-f", "ogv"]),
				"audio",
			],
			[
				makeFile("photo.jfif", [...still, "-c:v", "mjpeg", "-f", "image2"]),
				"image",
			],
			[
				makeFile("moving.apng", [...moving, "-plays", "0", "-f", "apng"]),
				"image",
			],
		] as const;
		const got: string[] = [];
		for (const [file] of cases) {
			const added = await upload(file, basename(file));
			expect(added.status).toBe(200);
			got.push(`${basename(file)} ${added.body.kind}`);
			expect(added.body.path).toBe(`media/imported/${basename(file)}`);
		}
		expect(got).toEqual(
			cases.map(([file, kind]) => `${basename(file)} ${kind}`),
		);
	});

	test("an audio stream or video container named as a desktop still is refused", async () => {
		const wav = makeFile("picture-tone.wav", [
			"-f",
			"lavfi",
			"-i",
			"sine=f=330:d=0.1",
		]);
		for (const file of [CLIP, wav]) {
			const rejected = await upload(file, "misnamed.tiff");
			expect(rejected.status).toBe(415);
			expect(rejected.body.error.code).toBe("unsupported_media");
		}
	});

	// 012517c93: each accepted media file remains readable when another upload reuses its name.
	test("same-name image imports preserve distinct content and reuse the same stored file for identical bytes", async () => {
		const images = ["red", "blue", "yellow"].map((color) =>
			makeFile(`palette-${color}.png`, [
				"-f",
				"lavfi",
				"-i",
				`color=c=${color}:s=16x16`,
				"-frames:v",
				"1",
			]),
		);
		for (const order of [
			[0, 1, 0, 2],
			[2, 0, 1, 1],
			[1, 2, 0, 2],
		]) {
			const saved = new Map<number, string>();
			const name = `upload-palette-${order.join("")}.png`;
			for (const i of order) {
				const file = images[i];
				if (!file) throw new Error("unknown fixture");
				const got = await upload(file, name);
				expect(got.status).toBe(200);
				expect(got.body.kind).toBe("image");
				const stored = join(projectDir, got.body.path);
				const previous = saved.get(i);
				if (previous !== undefined) expect(stored).toBe(previous);
				saved.set(i, stored);
				expect(new Set(saved.values()).size).toBe(saved.size);
				for (const [j, path] of saved) {
					const original = images[j];
					if (!original) throw new Error("unknown fixture");
					expect(readFileSync(path)).toEqual(readFileSync(original));
				}
			}
		}
	});

	test("empty, wrong-kind and reference-only rejection preserve existing imports and document", async () => {
		const png = makeFile("reject-source.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=16x16",
			"-frames:v",
			"1",
		]);
		const accepted = await upload(png, "keep.png");
		expect(accepted.status).toBe(200);
		const inserted = await call(p("/apply"), {
			commands: [
				{
					type: "segment.insert",
					params: {
						id: "preserved-import",
						asset: { ...accepted.body.asset, id: "preserved-import-asset" },
						at_us: 0,
						duration_us: 1_000_000,
					},
				},
			],
		});
		expect(inserted.status).toBe(200);
		const assertPlayable = async () => {
			const response = await fetch(
				`http://localhost${p("/media/preserved-import-asset")}`,
				{ unix: daemon.socketPath } as RequestInit,
			);
			expect(response.status).toBe(200);
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(
				new Uint8Array(readFileSync(png)),
			);
		};
		await assertPlayable();
		const dir = join(projectDir, "media/imported");
		const before = readdirSync(dir).sort();
		const snapshot = hashDocument(await doc());
		const saved = readFileSync(join(projectDir, accepted.body.path));
		for (const [name, body, as, status] of [
			["empty.mp4", new Uint8Array(), "", 400],
			["wrong.wav", readFileSync(png), "", 415],
			["new-reference.png", readFileSync(png), "&as=reference", 415],
			["keep.png", readFileSync(png), "&as=reference", 415],
		] as const) {
			const r = await call(p(`/import?name=${name}${as}`), undefined, {
				method: "POST",
				body,
			});
			expect(r.status).toBe(status);
			expect(readdirSync(dir).sort()).toEqual(before);
			expect(hashDocument(await doc())).toBe(snapshot);
			expect(readFileSync(join(projectDir, accepted.body.path))).toEqual(saved);
			await assertPlayable();
		}
	});

	test("concurrent successful reuse and rejected reference keep the accepted file", async () => {
		const png = makeFile("concurrent-source.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=blue:s=16x16",
			"-frames:v",
			"1",
		]);
		const accepted = await upload(png, "concurrent.png");
		expect(accepted.status).toBe(200);
		const dir = join(projectDir, "media/imported");
		const before = readdirSync(dir).sort();
		const snapshot = hashDocument(await doc());
		const [success, rejection] = await Promise.all([
			upload(png, "concurrent.png"),
			call(p("/import?name=concurrent.png&as=reference"), undefined, {
				method: "POST",
				body: readFileSync(png),
			}),
		]);
		expect(success.status).toBe(200);
		expect(rejection.status).toBe(415);
		expect(success.body.path).toBe(accepted.body.path);
		expect(readdirSync(dir).sort()).toEqual(before);
		expect(readFileSync(join(projectDir, accepted.body.path))).toEqual(
			readFileSync(png),
		);
		expect(hashDocument(await doc())).toBe(snapshot);
	});

	test("a body stream failing after one chunk removes its partial temp file", async () => {
		const dir = join(projectDir, "media/imported");
		const before = existsSync(dir) ? readdirSync(dir).sort() : [];
		const snapshot = hashDocument(await doc());
		let pulls = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (pulls++ === 0)
					controller.enqueue(new TextEncoder().encode("partial bytes"));
				else controller.error(new Error("upload interrupted"));
			},
		});
		// Streaming failure must happen before any route-context service is used.
		const ctx = new Proxy({} as RouteContext, {
			get() {
				throw new Error("unexpected service access");
			},
		});
		await expect(
			editRoute(
				new Request("http://localhost/import?name=interrupted.mp4", {
					method: "POST",
					body,
				}),
				ctx,
				daemon.projects.get(projectId),
				["import"],
				true,
			),
		).rejects.toThrow("upload interrupted");
		expect(readdirSync(dir).sort()).toEqual(before);
		expect(hashDocument(await doc())).toBe(snapshot);
	});

	test("placement refuses bytes changed after validation and preserves an existing destination", async () => {
		const dir = join(projectDir, "media/imported");
		const existing = join(dir, "guarded.png");
		const tmp = join(dir, ".validation-test.tmp");
		await Bun.write(existing, "existing user bytes");
		await Bun.write(tmp, "validated upload");
		const validated = await hashFile(tmp);
		await Bun.write(tmp, "changed upload with different length");
		await expect(
			placeImported(projectDir, "guarded.png", tmp, validated),
		).rejects.toThrow("changed after validation");
		expect(readFileSync(existing, "utf8")).toBe("existing user bytes");
		rmSync(tmp);
		rmSync(existing);
	});

	test("a user-owned hash-suffix name is preserved; concurrent duplicates reuse only equal bytes", async () => {
		const dir = join(projectDir, "media/imported");
		const tmp = join(dir, ".collision-first.tmp");
		await Bun.write(tmp, "new accepted bytes");
		const hash = await hashFile(tmp);
		const occupied = join(dir, "collision.png");
		const suffix = join(dir, `collision-${hash.sha256.slice(0, 8)}.png`);
		await Bun.write(occupied, "original user bytes");
		await Bun.write(suffix, "different user-named bytes");
		const second = join(dir, ".collision-second.tmp");
		await Bun.write(second, "new accepted bytes");
		const [a, b] = await Promise.all([
			placeImported(projectDir, "collision.png", tmp),
			placeImported(projectDir, "collision.png", second),
		]);
		expect(a.rel).toBe(b.rel);
		expect(a.rel).toBe(
			`media/imported/collision-${hash.sha256.slice(0, 8)}-2.png`,
		);
		expect(readFileSync(a.file, "utf8")).toBe("new accepted bytes");
		expect((await hashFile(a.file)).sha256).toBe(a.hashed.sha256);
		expect(readFileSync(occupied, "utf8")).toBe("original user bytes");
		expect(readFileSync(suffix, "utf8")).toBe("different user-named bytes");
		expect(existsSync(tmp)).toBe(false);
		expect(existsSync(second)).toBe(false);
	});

	test("a dangling symlink candidate is preserved and skipped", async () => {
		const dir = join(projectDir, "media/imported");
		const link = join(dir, "dangling.png");
		symlinkSync("missing-user-target.png", link);
		const tmp = join(dir, ".symlink-test.tmp");
		await Bun.write(tmp, "accepted bytes");
		const proc = Bun.spawn(
			[
				"bun",
				"-e",
				`import {placeImported} from ${JSON.stringify(resolve(import.meta.dir, "../src/import-file.ts"))}; console.log(JSON.stringify(await placeImported(${JSON.stringify(projectDir)},"dangling.png",${JSON.stringify(tmp)})));`,
			],
			{ stdout: "pipe", stderr: "pipe", timeout: 2000, killSignal: "SIGKILL" },
		);
		const output = await new Response(proc.stdout).text();
		expect(await proc.exited).toBe(0);
		const placed = JSON.parse(output) as { file: string };
		expect(placed.file).not.toBe(link);
		expect(readFileSync(placed.file, "utf8")).toBe("accepted bytes");
		expect(readlinkSync(link)).toBe("missing-user-target.png");
		expect(existsSync(tmp)).toBe(false);
	});

	test("unsupported hard links fall back to exclusive complete copy and preserve collisions", async () => {
		const dir = join(projectDir, "media/imported");
		const tmp = join(dir, ".fallback-test.tmp");
		const target = join(dir, "fallback.png");
		await Bun.write(tmp, "accepted fallback content");
		const hashed = await hashFile(tmp);
		const noLinks = () => {
			throw Object.assign(new Error("hard links unavailable"), {
				code: "ENOTSUP",
			});
		};
		publishImported(tmp, target, hashed, {
			link: noLinks,
			write: (fd, bytes, offset, length) =>
				writeSync(fd, bytes, offset, Math.min(length, 3)),
		});
		expect(readFileSync(target)).toEqual(readFileSync(tmp));
		expect((await hashFile(target)).sha256).toBe(hashed.sha256);
		expect(() =>
			publishImported(tmp, target, hashed, { link: noLinks, write: writeSync }),
		).toThrow();
		expect(readFileSync(target)).toEqual(readFileSync(tmp));
		const failed = join(dir, "failed-copy.png");
		expect(() =>
			publishImported(tmp, failed, hashed, {
				link: noLinks,
				write: (fd, bytes, offset, length) => {
					writeSync(fd, bytes, offset, Math.min(length, 3));
					throw new Error("disk write failed");
				},
			}),
		).toThrow("disk write failed");
		expect(existsSync(failed)).toBe(false);
		expect(readFileSync(tmp, "utf8")).toBe("accepted fallback content");
		const replaced = join(dir, "replaced-copy.png");
		expect(() =>
			publishImported(tmp, replaced, hashed, {
				link: noLinks,
				write: () => {
					rmSync(replaced);
					writeFileSync(replaced, "other writer bytes");
					throw new Error("copy interrupted");
				},
			}),
		).toThrow("copy interrupted");
		expect(readFileSync(replaced, "utf8")).toBe("other writer bytes");
		const replacedOnSuccess = join(dir, "replaced-success.png");
		let replacedOnce = false;
		expect(() =>
			publishImported(tmp, replacedOnSuccess, hashed, {
				link: noLinks,
				write: (fd, bytes, offset, length) => {
					if (!replacedOnce) {
						rmSync(replacedOnSuccess);
						writeFileSync(replacedOnSuccess, "successful external replacement");
						replacedOnce = true;
					}
					return writeSync(fd, bytes, offset, length);
				},
			}),
		).toThrow("destination changed during copy");
		expect(readFileSync(replacedOnSuccess, "utf8")).toBe(
			"successful external replacement",
		);

		rmSync(tmp);
	});

	test("the same name with other bytes keeps both; a file that is not media is a 415", async () => {
		const a = makeFile("dup.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=blue:s=32x32",
			"-frames:v",
			"1",
		]);
		const b = makeFile("dup2.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=green:s=32x32",
			"-frames:v",
			"1",
		]);
		const first = await upload(a, "dup.png");
		const again = await upload(a, "dup.png");
		const other = await upload(b, "dup.png");
		expect(again.body.path).toBe(first.body.path);
		expect(other.body.path).not.toBe(first.body.path);
		const junk = join(root, "notes.txt");
		await Bun.write(junk, "not a video");
		const importedBefore = readdirSync(
			join(projectDir, "media/imported"),
		).sort();
		const documentBefore = hashDocument(await doc());
		const refused = await upload(junk, "notes.mp4");
		expect(refused.status).toBe(415);
		expect(refused.body.error.code).toBe("unsupported_media");
		expect(readdirSync(join(projectDir, "media/imported")).sort()).toEqual(
			importedBefore,
		);
		expect(hashDocument(await doc())).toBe(documentBefore);
		const evil = await upload(a, "../../escape.png");
		expect(evil.body.path).toBe("media/imported/escape.png");
	});
});
