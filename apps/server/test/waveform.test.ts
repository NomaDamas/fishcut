// Waveform peaks (#1005): the read-only route the timeline draws sound clips from, and the sha256 cache behind it
// (one decode per content, shared by concurrent requests, a changed file never answers for another).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import { PEAKS_PER_SECOND, WaveformCache } from "../src/waveform.ts";

const root = mkdtempSync(join("/tmp", "fc-wave."));
const projectDir = join(root, "project");
let daemon: Daemon;
let token = "";

const sha = (path: string) =>
	new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");

function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

interface Peaks {
	ok: boolean;
	ready: boolean;
	sha256: string;
	peaks_per_second: number;
	duration_us: number;
	peaks: string;
	retry_ms?: number;
	error?: { code: string };
}

const api = (path: string) =>
	fetch(`${daemon.url}${path}`, {
		headers: { authorization: `Bearer ${token}` },
	});

let projectId = "";
const peaksUrl = (asset: string, wait?: number) =>
	`/api/projects/${projectId}/media/${asset}/peaks${wait === undefined ? "" : `?wait=${wait}`}`;

beforeAll(async () => {
	mkdirSync(join(projectDir, "media"), { recursive: true });
	// 0.5 s of silence, then 0.5 s of a half-scale tone: the peaks must show the step
	const tone = ffmpeg(join(projectDir, "media/step.wav"), [
		"-f",
		"lavfi",
		"-i",
		"anullsrc=r=48000:cl=mono:d=0.5",
		"-f",
		"lavfi",
		"-i",
		"aevalsrc=0.5*sin(2*PI*440*t):s=48000:d=0.5",
		"-filter_complex",
		"[0][1]concat=n=2:v=0:a=1",
	]);
	const other = ffmpeg(join(projectDir, "media/other.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=f=220:r=48000:d=0.3",
	]);
	const mute = ffmpeg(join(projectDir, "media/mute.mp4"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=black:s=64x64:r=30:d=0.2",
		"-pix_fmt",
		"yuv420p",
	]);
	const kinds = createDefaultKinds();
	const doc: VideoDocument = {
		...createDocument({
			name: "peaks",
			canvas: { width: 540, height: 960, fps: { num: 30, den: 1 } },
		}),
		assets: [
			createAsset(kinds, {
				id: "step",
				kind: "audio",
				source: { root: "project", path: "media/step.wav", sha256: sha(tone) },
				props: { duration_us: 1_000_000 },
			}),
			createAsset(kinds, {
				id: "other",
				kind: "audio",
				source: {
					root: "project",
					path: "media/other.wav",
					sha256: sha(other),
				},
				props: { duration_us: 300_000 },
			}),
			createAsset(kinds, {
				id: "mute",
				kind: "video",
				source: { root: "project", path: "media/mute.mp4", sha256: sha(mute) },
				props: {
					duration_us: 200_000,
					width: 64,
					height: 64,
					has_audio: false,
				},
			}),
			createAsset(kinds, {
				id: "silent",
				kind: "video",
				source: { root: "project", path: "media/mute.mp4", sha256: sha(mute) },
				props: { duration_us: 200_000, width: 64, height: 64 },
			}),
			createAsset(kinds, {
				id: "gone",
				kind: "audio",
				source: {
					root: "project",
					path: "media/gone.wav",
					sha256: sha(tone),
				},
				props: { duration_us: 1_000_000 },
			}),
			createAsset(kinds, {
				id: "title",
				kind: "text",
				props: { text: "x" },
			}),
		],
	};
	writeFileSync(join(projectDir, "document.json"), serializeDocument(doc));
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
	const opened = await fetch(`${daemon.url}/api/projects/open`, {
		method: "POST",
		headers: { authorization: `Bearer ${token}` },
		body: JSON.stringify({ path: projectDir }),
	});
	projectId = ((await opened.json()) as { project: { id: string } }).project.id;
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("GET /api/projects/:id/media/:asset/peaks", () => {
	test("peaks of an audio file show where it is silent and where it sounds", async () => {
		const res = await api(peaksUrl("step", 10_000));
		expect(res.status).toBe(200);
		const body = (await res.json()) as Peaks;
		expect(body.ready).toBe(true);
		expect(body.peaks_per_second).toBe(PEAKS_PER_SECOND);
		expect(Math.abs(body.duration_us - 1_000_000)).toBeLessThan(10_000);
		const peaks = Buffer.from(body.peaks, "base64");
		expect(Math.abs(peaks.length - PEAKS_PER_SECOND)).toBeLessThanOrEqual(1);
		const quiet = [...peaks.subarray(5, 95)];
		const loud = [...peaks.subarray(105, 195)];
		expect(Math.max(...quiet)).toBe(0);
		// a 0.5 full-scale sine peaks near 0.5 * 255 in every 5 ms bucket (440 Hz is 2.2 cycles per bucket)
		expect(Math.min(...loud)).toBeGreaterThan(110);
		expect(Math.max(...loud)).toBeLessThan(140);
		expect(body.sha256).toBe(sha(join(projectDir, "media/step.wav")));
		expect(
			JSON.parse(
				readFileSync(
					join(root, "data/cache/waveform", `${body.sha256}.json`),
					"utf8",
				),
			).peaks,
		).toBe(body.peaks);
	});

	test("a decode that is not done yet answers 202 and the next ask picks it up", async () => {
		const first = await api(peaksUrl("other", 0));
		expect(first.status).toBe(202);
		const pending = (await first.json()) as Peaks;
		expect(pending.ready).toBe(false);
		expect(pending.retry_ms).toBeGreaterThan(0);
		const second = await api(peaksUrl("other", 10_000));
		expect(second.status).toBe(200);
		expect(((await second.json()) as Peaks).ready).toBe(true);
	});

	test("a video the document does not mark silent but that has no sound stream answers empty peaks", async () => {
		const res = await api(peaksUrl("silent", 10_000));
		expect(res.status).toBe(200);
		const body = (await res.json()) as Peaks;
		expect(body.ready).toBe(true);
		expect(body.peaks).toBe("");
		expect(body.duration_us).toBe(0);
	});

	test("assets without sound, without a file, or unknown are machine-readable 404s", async () => {
		for (const [id, code] of [
			["mute", "no_sound"],
			["title", "media_unavailable"],
			["gone", "media_unavailable"],
			["nope", "not_found"],
		] as const) {
			const res = await api(peaksUrl(id));
			expect(res.status).toBe(404);
			expect(((await res.json()) as Peaks).error?.code).toBe(code);
		}
	});

	test("the route needs the token like every other route", async () => {
		const bare = await fetch(`${daemon.url}${peaksUrl("step")}`);
		expect(bare.status).toBe(401);
	});
});

describe("WaveformCache", () => {
	// 490086e3a: independent of the decoder chunk boundaries, each 5 ms bucket
	// contains the greatest absolute sample. Concurrent reads share a content result.
	test("generated sample chunks produce the same waveform buckets", async () => {
		const file = join(projectDir, "media/step.wav");
		const samples = Float32Array.from(
			{ length: 243 },
			(_, i) => (((i * 13) % 41) - 20) / 16,
		);
		const expected = [];
		for (let i = 0; i < samples.length; i += 80)
			expected.push(
				Math.round(
					255 *
						Math.min(1, Math.max(...samples.slice(i, i + 80).map(Math.abs))),
				),
			);
		for (const width of [1, 31, 80, 131]) {
			let calls = 0;
			const dir = join(root, `chunks-${width}`);
			mkdirSync(dir);
			const cache = new WaveformCache(dir, async (_, push) => {
				calls++;
				for (let i = 0; i < samples.length; i += width)
					push(samples.slice(i, i + width));
			});
			const [a, b] = await Promise.all([cache.get(file), cache.get(file)]);
			expect(a).toEqual(b);
			expect(calls).toBe(1);
			expect([...Buffer.from(a.peaks, "base64")]).toEqual(expected);
			expect(a.duration_us).toBe(
				Math.round((samples.length / 16000) * 1000000),
			);
		}
	});
	test("one decode per content: concurrent asks share it, the same bytes elsewhere reuse it", async () => {
		const dir = join(root, "cache-a");
		mkdirSync(dir, { recursive: true });
		const file = join(projectDir, "media/step.wav");
		const copy = join(root, "copy.wav");
		copyFileSync(file, copy);
		let decodes = 0;
		const fake = async (_: string, push: (s: Float32Array) => void) => {
			decodes++;
			await Bun.sleep(20);
			push(new Float32Array(16_000).fill(0.25));
		};
		const cache = new WaveformCache(dir, fake);
		const [a, b] = await Promise.all([cache.get(file), cache.get(file)]);
		expect(decodes).toBe(1);
		expect(a).toEqual(b);
		expect(a.duration_us).toBe(1_000_000);
		expect([...Buffer.from(a.peaks, "base64")].every((p) => p === 64)).toBe(
			true,
		);
		expect(cache.read(a.sha256)).toBe(cache.read(a.sha256));
		// another path with the same bytes, by sha256: no decode, no read of the file
		await cache.get(join(root, "not-there.wav"), a.sha256);
		await new WaveformCache(dir, fake).get(copy);
		expect(decodes).toBe(1);
	});

	test("a document sha256 that does not match the file stores the entry under the real one", async () => {
		const dir = join(root, "cache-b");
		const fake = async (_: string, push: (s: Float32Array) => void) =>
			push(new Float32Array(800).fill(0.5));
		const cache = new WaveformCache(dir, fake);
		const wrong = "0".repeat(64);
		const w = await cache.get(join(projectDir, "media/other.wav"), wrong);
		expect(w.sha256).toBe(sha(join(projectDir, "media/other.wav")));
		expect(cache.read(wrong)).toBeUndefined();
		expect(cache.read("../../etc/passwd")).toBeUndefined();
	});
});
