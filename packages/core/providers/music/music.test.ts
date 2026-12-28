// MusicRecognition: window rules, result parsing and error mapping, the fake provider through the real file
// contract, and the shazamio provider's command line against a stub `uv`. No test reaches the network.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import { FAKE_MUSIC_MODEL, FakeMusicProvider } from "../test/fake-music.ts";
import { SHAZAM_JOB, SHAZAMIO_SPEC, ShazamioProvider } from "./shazamio.ts";
import {
	checkMusicSegments,
	DEFAULT_WINDOW_US,
	defaultMusicSegments,
	type MusicRecognitionRequest,
	readMusicResult,
} from "./types.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-music."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const S = 1_000_000;

describe("windows", () => {
	test("default windows spread over the file without overlapping", () => {
		// 33.8 s holds two 12 s windows, each centered in a half
		expect(defaultMusicSegments(33_785_034)).toEqual([
			{ start_us: 2_446_258, duration_us: 12 * S },
			{ start_us: 19_338_775, duration_us: 12 * S },
		]);
		// a long file: three 12 s windows, each centered in a third
		const long = defaultMusicSegments(300 * S);
		expect(long).toHaveLength(3);
		expect(long.map((w) => w.duration_us)).toEqual([12 * S, 12 * S, 12 * S]);
		expect(long.map((w) => w.start_us)).toEqual([44 * S, 144 * S, 244 * S]);
		// short files: one window, the whole file
		expect(defaultMusicSegments(5 * S)).toEqual([
			{ start_us: 0, duration_us: 5 * S },
		]);
		expect(defaultMusicSegments(0)).toEqual([]);
	});

	test("caller windows are checked", () => {
		expect(
			checkMusicSegments(
				[{ start_us: 0, duration_us: 5 * S }],
				DEFAULT_WINDOW_US,
			),
		).toEqual([{ start_us: 0, duration_us: 5 * S }]);
		for (const bad of [
			[],
			"x",
			[{ start_us: -1, duration_us: S }],
			[{ start_us: 0.5, duration_us: S }],
			[{ start_us: 0, duration_us: 0 }],
			[{ start_us: 0, duration_us: 13 * S }],
			[{ start_us: 0, duration_us: S, extra: 1 }],
			[null],
			Array.from({ length: 11 }, () => ({ start_us: 0, duration_us: S })),
		])
			expect(() => checkMusicSegments(bad, DEFAULT_WINDOW_US)).toThrow();
	});
});

describe("result parsing", () => {
	const w0 = { start_us: 0, duration_us: S };
	const w1 = { start_us: 2 * S, duration_us: S };
	const segs = [w0, w1];

	test("a found song keeps its plain fields; no match is a normal result", () => {
		const r = readMusicResult(
			{
				matches: [
					{
						...w0,
						matched: true,
						title: "T",
						artist: "A",
						url: "https://x/1",
						isrc: "I",
						provider_track_id: "1",
						ignored: "dropped",
					},
					{ ...w1, matched: false, title: "dropped" },
				],
			},
			segs,
			"p",
		);
		expect(r.matches).toEqual([
			{
				...w0,
				matched: true,
				title: "T",
				artist: "A",
				url: "https://x/1",
				isrc: "I",
				provider_track_id: "1",
			},
			{ ...w1, matched: false },
		]);
	});

	test.each([
		["not an object", []],
		["not a list", { matches: "x" }],
		["wrong count", { matches: [] }],
		[
			"window moved",
			{
				matches: [
					{ start_us: 1, duration_us: S, matched: false },
					{ ...w1, matched: false },
				],
			},
		],
		[
			"matched without a title",
			{
				matches: [
					{ ...w0, matched: true },
					{ ...w1, matched: false },
				],
			},
		],
		[
			"matched not a boolean",
			{
				matches: [
					{ ...w0, matched: "yes" },
					{ ...w1, matched: false },
				],
			},
		],
	])("bad_result: %s", (_name, raw) => {
		try {
			readMusicResult(raw, segs, "p");
			throw new Error("should have thrown");
		} catch (error) {
			expect((error as ProviderError).code).toBe("bad_result");
		}
	});

	test("service trouble is a retryable error, anything else a plain failure", () => {
		for (const code of ["network", "rate_limited"]) {
			try {
				readMusicResult({ error: { code, message: "m" } }, segs, "p");
				throw new Error("should have thrown");
			} catch (error) {
				expect((error as ProviderError).code).toBe(code);
				expect((error as ProviderError).retryable).toBe(true);
			}
		}
		try {
			readMusicResult({ error: { code: "other", message: "m" } }, segs, "p");
			throw new Error("should have thrown");
		} catch (error) {
			expect((error as ProviderError).code).toBe("provider_failed");
			expect((error as ProviderError).retryable).toBe(false);
		}
	});
});

describe("fake provider through the file contract", () => {
	const req = (file: string): MusicRecognitionRequest => ({
		model: FAKE_MUSIC_MODEL,
		file,
		segments: [
			{ start_us: 0, duration_us: S },
			{ start_us: 2 * S, duration_us: S },
			{ start_us: 4 * S, duration_us: S },
		],
	});

	test("matches come back per window; progress is reported", async () => {
		const workDir = temp();
		const seen: number[] = [];
		const r = await new FakeMusicProvider().recognize(req("/tmp/song.mp4"), {
			workDir,
			progress: (f) => seen.push(f),
		});
		expect(r.matches.map((m) => m.matched)).toEqual([true, false, true]);
		expect(r.matches[0]).toMatchObject({
			title: "Fake Song",
			artist: "Fake Artist",
			isrc: "XX0000000001",
			provider_track_id: "42",
		});
		expect(seen.at(-1)).toBe(1);
		// the request file carries plain fields only
		expect(
			Object.keys(
				JSON.parse(readFileSync(join(workDir, "music.request.json"), "utf8")),
			),
		).toEqual(["file", "segments"]);
	});

	test("rate limit and network loss are retryable; a broken result is bad_result", async () => {
		const run = (name: string) =>
			new FakeMusicProvider()
				.recognize(req(`/tmp/${name}.mp4`), { workDir: temp() })
				.then(
					() => undefined,
					(e: ProviderError) => e,
				);
		const limited = await run("ratelimited");
		expect([limited?.code, limited?.retryable]).toEqual(["rate_limited", true]);
		const offline = await run("offline");
		expect([offline?.code, offline?.retryable]).toEqual(["network", true]);
		expect((await run("garbage"))?.code).toBe("bad_result");
	});

	test("a relative path or a bad window is refused before a program starts", async () => {
		const p = new FakeMusicProvider();
		const rel = await p
			.recognize(req("song.mp4"), { workDir: temp() })
			.catch((e: ProviderError) => e);
		expect((rel as ProviderError).code).toBe("bad_request");
		const far = await p
			.recognize(
				{
					...req("/tmp/a.mp4"),
					segments: [{ start_us: 0, duration_us: 20 * S }],
				},
				{ workDir: temp() },
			)
			.catch((e: ProviderError) => e);
		expect((far as ProviderError).code).toBe("bad_request");
	});
});

describe("shazamio provider", () => {
	test("is the shipped default for music_recognition, so callers name no provider", () => {
		const { registry, catalog } = createDefaultProviders();
		const model = catalog.defaultFor(CAPABILITIES.musicRecognition, "ko");
		expect(model?.served_by).toBe("shazamio");
		expect(model?.license).toBe("MIT");
		expect(model?.description).toContain("비공식");
		expect(model?.description).toContain("인터넷");
		expect(
			registry.require(model?.served_by ?? "", CAPABILITIES.musicRecognition)
				.runs,
		).toBe("local");
	});

	test("runs the pinned shazamio through uv and parses the result file", async () => {
		const bin = temp();
		const log = join(bin, "uv.args");
		// stub uv: record argv, write one unmatched window per requested one
		writeFileSync(
			join(bin, "uv"),
			`#!/bin/sh
printf '%s\\n' "$@" > "${log}"
req=$(eval echo \\\${$#-1}); res=$(eval echo \\\${$#})
printf '%s' '{"matches":[{"start_us":0,"duration_us":1000000,"matched":false}]}' > "$res"
`,
		);
		chmodSync(join(bin, "uv"), 0o755);
		const before = process.env.PATH;
		process.env.PATH = `${bin}:${before}`;
		try {
			const r = await new ShazamioProvider().recognize(
				{
					model:
						createDefaultProviders().catalog.get("shazam-unofficial") ??
						FAKE_MUSIC_MODEL,
					file: "/tmp/x.mp4",
					segments: [{ start_us: 0, duration_us: S }],
				},
				{ workDir: temp() },
			);
			expect(r.matches).toEqual([
				{ start_us: 0, duration_us: S, matched: false },
			]);
		} finally {
			process.env.PATH = before;
		}
		const args = readFileSync(log, "utf8").trim().split("\n");
		expect(args.slice(0, 5)).toEqual([
			"run",
			"--quiet",
			"--with",
			SHAZAMIO_SPEC,
			"--script",
		]);
		expect(SHAZAMIO_SPEC).toBe("shazamio==0.9.0");
		expect(args[5]).toBe(SHAZAM_JOB);
	});
});
