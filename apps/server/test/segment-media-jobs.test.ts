// The timeline menu's file-making jobs (#1168) against an in-process daemon and real ffmpeg: 정지 화면
// (`media.freeze_frame`), 거꾸로 재생 (`media.reverse`, and back), 편집점으로 나누기 (`media.split_cuts`), each one history entry
// that one undo takes back, and the 파일 위치 열기 path route. The clip is black, white and blue for 1 s each with a tone.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { ProviderSet } from "@fishcut/core/providers";
import { Daemon } from "../src/daemon.ts";
import { onlySegment } from "../src/export/export-job.ts";
import { videoRestyleJob } from "../src/restyle-jobs.ts";
import { cutTimes } from "../src/segment-media-jobs.ts";
import { videoProcessJob } from "../src/video-edit-jobs.ts";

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
// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
const segments = async (track: string): Promise<any[]> =>
	// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
	(await doc()).tracks.find((t: any) => t.id === track).segments;

async function job(type: string, params: Record<string, unknown>) {
	const started = await call(p("/jobs"), { type, params });
	expect(started.status).toBe(200);
	const id = started.body.job.id;
	for (let i = 0; i < 60; i++) {
		const j = (await call(`/api/jobs/${id}?wait=2`)).body.job;
		if (!["queued", "running"].includes(j.status)) return j;
	}
	throw new Error(`${type} did not end`);
}

beforeAll(async () => {
	root = mkdtempSync(join("/tmp", "fc-segtools."));
	const clip = join(root, "three.mp4");
	const make = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		...["-f", "lavfi", "-i", "color=c=black:s=320x568:r=30:d=1"],
		...["-f", "lavfi", "-i", "color=c=white:s=320x568:r=30:d=1"],
		...["-f", "lavfi", "-i", "color=c=blue:s=320x568:r=30:d=1"],
		...["-f", "lavfi", "-i", "sine=frequency=440:duration=3"],
		"-filter_complex",
		"[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
		...[
			"-map",
			"[v]",
			"-map",
			"3:a",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
		],
		clip,
	]);
	if (make.exitCode !== 0) throw new Error(make.stderr.toString());
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectDir = join(root, "proj");
	const opened = await call("/api/projects/open", {
		path: projectDir,
		create: true,
		name: "segment tools",
	});
	projectId = opened.body.project.id;
	const imported = await call(p("/import?name=three.mp4"), undefined, {
		method: "POST",
		body: readFileSync(clip),
		headers: { "content-type": "application/octet-stream" },
	});
	expect(imported.status).toBe(200);
	const placed = await call(p("/apply"), {
		label: "setup",
		commands: [
			{
				type: "asset.add",
				params: { ...imported.body.asset, id: "asset_three" },
			},
			{ type: "track.add", params: { id: "v1", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "v1",
					id: "seg_three",
					asset_id: "asset_three",
					at_us: 0,
					duration_us: 3_000_000,
					source: { in_us: 0, out_us: 3_000_000 },
				},
			},
		],
	});
	expect(placed.status).toBe(200);
}, 60_000);

afterAll(async () => {
	await daemon?.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("파일 위치 열기", () => {
	test("the path route answers the asset's absolute file; a text asset has none", async () => {
		const r = await call(p("/media/asset_three/path"));
		expect(r.status).toBe(200);
		expect(r.body.path.startsWith(realpathSync(projectDir))).toBe(true);
		expect(existsSync(r.body.path)).toBe(true);
		expect((await call(p("/media/nope/path"))).status).toBe(404);
	});
});

describe("편집점으로 나누기 (media.split_cuts)", () => {
	// covers(command): timeline-menu-split-cuts
	test("splits at the two colour changes in one entry; one undo joins them again", async () => {
		const j = await job("media.split_cuts", { segment_id: "seg_three" });
		expect(j.status).toBe("done");
		expect(j.result.cuts).toBe(2);
		const segs = await segments("v1");
		expect(
			segs.map((s: { at_us: number }) => Math.round(s.at_us / 100_000)),
		).toEqual([0, 10, 20]);
		await call(p("/undo"), {});
		expect((await segments("v1")).length).toBe(1);
	}, 60_000);

	test("scene detection follows the held speed ramp after the clip has already been split", async () => {
		const setup = await call(p("/apply"), {
			commands: [
				{
					type: "segment.set_speed_curve",
					params: {
						segment_id: "seg_three",
						points: [
							{ x: 0, speed: 0.5, easing: "hold" },
							{ x: 0.5, speed: 1.5, easing: "hold" },
							{ x: 1, speed: 1.5 },
						],
					},
				},
				{
					type: "segment.split",
					params: {
						segment_id: "seg_three",
						at_us: 400_000,
						new_id: "scene-right",
					},
				},
			],
		});
		expect(setup.status).toBe(200);
		try {
			const j = await job("media.split_cuts", { segment_id: "scene-right" });
			expect(j.status, String(j.error ?? "")).toBe("done");
			expect(j.result.cuts).toBe(2);
			// The first 1.5 timeline seconds cover 0.75s of source. From there it plays at 1.5x.
			expect(
				(await segments("v1")).map((s: { at_us: number }) => s.at_us),
			).toEqual([0, 400_000, 1_666_667, 2_333_333]);
			expect((await call(p("/undo"), {})).body.undone).toHaveLength(1);
		} finally {
			await call(p("/undo"), {});
		}
	}, 60_000);

	test("cutTimes maps source times onto the timeline, latest first, and drops slivers", () => {
		const s = {
			id: "s",
			kind: "video",
			asset_id: "a",
			at_us: 1_000_000,
			duration_us: 2_000_000,
			source: { in_us: 4_000_000, out_us: 8_000_000 },
			timing: "measured" as const,
			props: {},
		};
		expect(
			cutTimes(
				s,
				[
					3_000_000, 5_000_000, 5_100_000, 7_900_000, 6_000_000, 6_000_000,
					9_000_000,
				],
			),
		).toEqual([2_000_000, 1_500_000]);
	});
});

test("optical flow accepts an anchored slow clip even when its integer source range rounds to 1x", async () => {
	const setup = await call(p("/apply"), {
		commands: [
			{
				type: "segment.set_source",
				params: {
					segment_id: "seg_three",
					in_us: 0,
					out_us: 2_999_999,
					duration_us: 3_000_000,
				},
			},
			{
				type: "segment.split",
				params: {
					segment_id: "seg_three",
					at_us: 600_000,
					new_id: "optical-right",
				},
			},
		],
	});
	expect(setup.status).toBe(200);
	try {
		const prepared = videoProcessJob().prepare(
			daemon.projects.get(projectId),
			{ segment_id: "seg_three", process: "optical_flow" },
			{ local: true },
		);
		expect(prepared.worker).toMatchObject({
			in_us: 0,
			out_us: 600000,
			speed: 1,
		});
	} finally {
		await call(p("/undo"), {});
	}
});

describe("정지 화면 (media.freeze_frame)", () => {
	// covers(command): timeline-menu-freeze
	test("a picture of the frame goes in at at_us for 3 s and the rest moves right; one undo", async () => {
		const j = await job("media.freeze_frame", {
			segment_id: "seg_three",
			at_us: 1_500_000,
		});
		expect(j.status).toBe("done");
		expect(existsSync(join(projectDir, j.result.path))).toBe(true);
		const segs = await segments("v1");
		expect(
			segs.map((s: { kind: string; at_us: number }) => [s.kind, s.at_us]),
		).toEqual([
			["video", 0],
			["image", 1_500_000],
			["video", 4_500_000],
		]);
		const still = (await doc()).assets.find(
			(a: { kind: string }) => a.kind === "image",
		);
		expect(still.provenance.provider).toBe("fishcut.freeze");
		expect(still.props.width).toBe(320);
		await call(p("/undo"), {});
		expect((await segments("v1")).length).toBe(1);
	}, 60_000);
});

describe("거꾸로 재생 (media.reverse)", () => {
	// covers(command): timeline-menu-reverse
	test("the segment plays the reversed file of its range; again goes back without a new file", async () => {
		const j = await job("media.reverse", { segment_id: "seg_three" });
		expect(j.status).toBe("done");
		expect(j.result.made).toBe(true);
		const [rev] = await segments("v1");
		const asset = (await doc()).assets.find(
			(a: { id: string }) => a.id === rev.asset_id,
		);
		expect(asset.provenance.provider).toBe("fishcut.reverse");
		expect(rev.source).toEqual({ in_us: 0, out_us: 3_000_000 });
		// the first frame of the reversed file is blue (the original's last colour)
		const probe = Bun.spawnSync([
			FFMPEG,
			"-v",
			"error",
			"-i",
			join(projectDir, j.result.path),
			"-frames:v",
			"1",
			"-vf",
			"scale=1:1",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		]);
		const [r, g, b] = probe.stdout;
		expect((b ?? 0) > 150 && (r ?? 0) < 80 && (g ?? 0) < 80).toBe(true);
		const back = await job("media.reverse", { segment_id: "seg_three" });
		expect(back.result.made).toBe(false);
		const [orig] = await segments("v1");
		expect(orig.asset_id).toBe("asset_three");
		expect(
			(await doc()).assets.some((a: { id: string }) => a.id === rev.asset_id),
		).toBe(false);
	}, 120_000);
});

describe("고른 조각 내보내기 (export.render segment_id)", () => {
	// covers(command): timeline-menu-export-segment
	test("onlySegment keeps that segment alone from 0 and drops the notes; an unknown id is refused", async () => {
		const d = await doc();
		const one = onlySegment(
			{
				...d,
				notes: [
					{ id: "n", text: "x", at_us: 0, author: "human", status: "open" },
				],
			},
			"seg_three",
		);
		const all = one.tracks.flatMap((t) => t.segments);
		expect(all.map((s) => [s.id, s.at_us])).toEqual([["seg_three", 0]]);
		expect(one.notes).toBeUndefined();
		expect(() => onlySegment(d, "nope")).toThrow("does not exist");
		const refused = await call(p("/jobs"), {
			type: "export.render",
			params: { segment_id: "nope" },
		});
		expect(refused.status).toBe(404);
	});
});

describe("a file made from a fetched video keeps its credit (#2734)", () => {
	// the test's own clip with the 출처 기록 a 사진과 영상 검색 fetch writes; the author and the page are invented
	const RECORD = {
		source: "openverse",
		source_id: "id-1",
		source_url: "https://video.example.org/1",
		title: "Colour Bars",
		author: "Jane Example",
		author_url: null,
		license_id: "CC-BY-4.0",
		license_url: "https://creativecommons.org/licenses/by/4.0/",
		attribution_text: "Colour Bars by Jane Example",
		fetched_at: "2026-12-23T00:00:00.000Z",
		via: null,
		preview_only: false,
	};
	const LINE =
		'"Colour Bars", Jane Example, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), https://video.example.org/1';
	const CHANGED = `${LINE}, 고쳐 씀`;

	/** A project of its own that plays the fetched clip, and what a post of it must credit. */
	async function fetchedProject(name: string) {
		const opened = await call("/api/projects/open", {
			path: join(root, name),
			create: true,
			name,
		});
		const id = opened.body.project.id;
		const at = (rest: string) => `/api/projects/${id}${rest}`;
		const imported = await call(at("/import?name=three.mp4"), undefined, {
			method: "POST",
			body: readFileSync(join(root, "three.mp4")),
			headers: { "content-type": "application/octet-stream" },
		});
		const apply = async (...commands: unknown[]) => {
			const applied = await call(at("/apply"), { label: "test", commands });
			expect(applied.status, JSON.stringify(applied.body)).toBe(200);
		};
		await apply(
			{
				type: "asset.add",
				params: {
					...imported.body.asset,
					id: "fetched",
					provenance: {
						provider: "openverse",
						recipe_hash: "0".repeat(64),
						params: RECORD,
					},
				},
			},
			{ type: "track.add", params: { id: "v1", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "v1",
					id: "clip",
					asset_id: "fetched",
					at_us: 0,
					duration_us: 3_000_000,
					source: { in_us: 0, out_us: 3_000_000 },
				},
			},
		);
		return {
			id,
			apply,
			run: async (type: string, params: Record<string, unknown>) => {
				const started = await call(at("/jobs"), { type, params });
				expect(started.status, JSON.stringify(started.body)).toBe(200);
				const j = (await call(`/api/jobs/${started.body.job.id}?wait=60`)).body
					.job;
				expect(j.status, String(j.error ?? "")).toBe("done");
			},
			doc: async () => (await call(at(""))).body.doc,
			credits: async () =>
				(await call(at("/publishing/copy"))).body.credits.required,
		};
	}

	test("거꾸로 재생, then 영상 처리 of the reversed file, then without the original in the media bin", async () => {
		const project = await fetchedProject("credit-reverse");
		expect(await project.credits()).toEqual([LINE]);
		await project.run("media.reverse", { segment_id: "clip" });
		expect(await project.credits()).toEqual([CHANGED]);
		await project.run("video.process", {
			segment_id: "clip",
			process: "denoise",
		});
		// the reversed file left the document with the second edit, so nothing leads back to the original any more
		expect(
			(await project.doc()).assets.map(
				(a: { provenance?: { provider: string } }) => a.provenance?.provider,
			),
		).toEqual(["openverse", "ffmpeg"]);
		expect(await project.credits()).toEqual([CHANGED]);
		await project.apply({
			type: "asset.delete",
			params: { asset_id: "fetched" },
		});
		expect(await project.credits()).toEqual([CHANGED]);
	}, 120_000);

	test("정지 화면: the still alone", async () => {
		const project = await fetchedProject("credit-freeze");
		await project.run("media.freeze_frame", {
			segment_id: "clip",
			at_us: 1_500_000,
		});
		const clips = (await project.doc()).tracks
			.flatMap((t: { segments: unknown[] }) => t.segments)
			.filter((s: { kind: string }) => s.kind === "video");
		await project.apply(
			...clips.map((s: { id: string }) => ({
				type: "segment.delete",
				params: { segment_id: s.id },
			})),
		);
		expect(await project.credits()).toEqual([CHANGED]);
	}, 60_000);

	test("AI 화풍: no provider ships, so a stand-in model answers with the clip itself", async () => {
		const { id, credits, doc } = await fetchedProject("credit-restyle");
		const model = { id: "stand-in", served_by: "stand-in", params: {} };
		const set = {
			catalog: { forCapability: () => [model], pick: () => model },
			registry: { require: () => ({}), get: () => ({}) },
		} as unknown as ProviderSet;
		const target = daemon.projects.get(id);
		const prepared = videoRestyleJob(set).prepare(
			target,
			{ segment_id: "clip", prompt: "watercolour" },
			{ local: true },
		);
		const { source } = (await doc()).assets[0];
		prepared.finish(
			target,
			{
				...source,
				sha256: "c".repeat(64),
				metadata: { width: 320, height: 568 },
			},
			{ id: "job_test" } as never,
		);
		expect(await credits()).toEqual([CHANGED]);
	}, 60_000);
});
