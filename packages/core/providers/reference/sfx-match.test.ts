// 효과음 맞춤 (#1429): the ranking of made-up sounds (a pop, a whoosh and a ding: the right one wins), the source order
// with injected sources (a source is only asked about the events the earlier ones did not answer well enough), the sync
// anchor, and the sources that read this Mac's files (a kit with a pinned sha256, a CapCut cache read from a folder of
// the test's own). The embedder is a fake that answers from a table, so no model runs here.
import { afterAll, describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG, ffmpegMissing } from "../../ffmpeg/index.ts";
import type {
	ClipDescription,
	ClipRequest,
	Description,
	SfxEmbedder,
	SoundFeatures,
} from "../audio/embedding.ts";
import type { RunContext } from "../provider.ts";
import { runTool } from "../speech/audio.ts";
import {
	featureSimilarity,
	matchSfx,
	SFX_MATCH_RULES,
	SFX_TYPE_SENTENCES,
	type SfxMatchEvent,
	type SfxSource,
	type SoundCandidate,
	scoreSound,
	syncAnchor,
	typeFit,
} from "./sfx-match.ts";
import {
	capcutCacheSounds,
	capcutCacheSource,
	localKitSource,
	onlineSource,
} from "./sfx-sources.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function temp(): string {
	const d = mkdtempSync(join(tmpdir(), "fishcutsfxm."));
	temps.push(d);
	return d;
}

// ---- made-up sounds -----------------------------------------------------------------------------------------------------

/** Three orthogonal-ish directions in a 4-dimensional "CLAP" space, one per sound kind, and a fourth for noise. */
const AXIS: Readonly<Record<string, readonly number[]>> = {
	pop: [1, 0, 0, 0],
	whoosh: [0, 1, 0, 0],
	ding: [0, 0, 1, 0],
	click: [0, 0, 0, 1],
};
const FEATURES = {
	pop: {
		duration_s: 0.25,
		peak_db: -10,
		attack_ms: 10,
		decay_ms: 90,
		centroid_hz: 900,
		hf_ratio: 0.02,
	},
	whoosh: {
		duration_s: 1.4,
		peak_db: -10,
		attack_ms: 400,
		decay_ms: 500,
		centroid_hz: 3500,
		hf_ratio: 0.5,
	},
	ding: {
		duration_s: 0.8,
		peak_db: -10,
		attack_ms: 5,
		decay_ms: 600,
		centroid_hz: 2400,
		hf_ratio: 0.1,
	},
	click: {
		duration_s: 0.05,
		peak_db: -10,
		attack_ms: 2,
		decay_ms: 20,
		centroid_hz: 5000,
		hf_ratio: 0.6,
	},
} satisfies Record<string, SoundFeatures>;
const unit = (v: readonly number[]) => {
	const n = Math.hypot(...v) || 1;
	return v.map((x) => x / n);
};
/** `kind` with a `tilt` toward another kind: a candidate that is mostly a pop and a little of something else. */
const mix = (kind: string, other = "click", tilt = 0) =>
	unit(
		(AXIS[kind] ?? [0, 0, 0, 0]).map(
			(x, i) => x + tilt * (AXIS[other]?.[i] ?? 0),
		),
	);

/** An embedder that knows a sound by its file name: `<kind>` or `<kind>~<other>@<tilt>` before the extension. */
class TableEmbedder implements SfxEmbedder {
	calls: string[][] = [];
	async embed(
		clips: readonly ClipRequest[],
		texts: readonly string[],
	): Promise<Description> {
		this.calls.push(clips.map((c) => c.id));
		const features: Readonly<Record<string, SoundFeatures>> = FEATURES;
		const out: ClipDescription[] = clips.map((c) => {
			const name = c.path.replace(/^.*\//, "").replace(/\.[a-z0-9]+$/, "");
			const m =
				/^(?:event_\d+_|cand_)?(\w+?)(?:~(\w+)@([\d.]+))?(?:_\w*)?$/.exec(name);
			const kind = m?.[1] && AXIS[m[1]] ? m[1] : null;
			if (c.id.startsWith("event_")) {
				const type = EVENT_KIND.get(c.id);
				if (!type)
					return {
						id: c.id,
						embedding: null,
						features: null,
						total_s: null,
						error: "no sound",
					};
				return {
					id: c.id,
					embedding: mix(type),
					features: features[type] ?? null,
					total_s: 1,
					error: null,
				};
			}
			if (!kind)
				return {
					id: c.id,
					embedding: null,
					features: null,
					total_s: null,
					error: "unreadable",
				};
			return {
				id: c.id,
				embedding: mix(kind, m?.[2] ?? "click", Number(m?.[3] ?? 0)),
				features: features[kind] ?? null,
				total_s: name.includes("long") ? 90 : 1.2,
				error: null,
			};
		});
		// the type sentences sit on the same axes as the kinds they name
		const sentenceKind = new Map(
			Object.entries(SFX_TYPE_SENTENCES).map(([k, s]) => [s, k]),
		);
		return {
			model: "table",
			clips: out,
			texts: new Map(
				texts.map((t) => [t, mix(sentenceKind.get(t) ?? "click")]),
			),
		};
	}
}
/** event id -> the kind its snippet sounds like (set per test). */
const EVENT_KIND = new Map<string, string>();

function event(type: string, index: number): SfxMatchEvent {
	return {
		index,
		at_us: 1_000_000 + index * 2_000_000,
		duration_us: 200_000,
		type,
		level_db: -20,
		evidence: "heard" as const,
		anchor: { what: null, type: null, offset_us: null },
	};
}

function events(types: string[]): SfxMatchEvent[] {
	return types.map(event);
}

const RECORD = {
	shots: [
		{ index: 1, start_us: 0 },
		{ index: 2, start_us: 3_000_000 },
	],
	captions: [{ id: "text_001", start_us: 5_020_000, text: "Hello" }],
	music: { beats_us: [1_090_000, 7_000_000] },
} as never;

async function stemFile(dir: string): Promise<string> {
	const stem = join(dir, "effects.wav");
	await runTool([
		FFMPEG,
		"-nostdin",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:duration=8",
		stem,
	]);
	return stem;
}

/** A source that offers fixed candidates and counts the events it was asked about. */
function fixedSource(
	id: SfxSource["id"],
	files: string[],
	asked: number[][],
	opts: Partial<Pick<SoundCandidate, "for_types">> = {},
): SfxSource {
	return {
		id,
		async offer(evs) {
			asked.push(evs.map((e) => e.index));
			return {
				status: "ok",
				candidates: files.map((f) => ({
					id: `${id}:${f}`,
					source: id,
					label: f,
					file: `/x/cand_${f}.mp3`,
					license: "test",
					resource: { f },
					...opts,
				})),
			};
		},
	};
}

const ctx = (): RunContext => ({ workDir: temp() });

describe("scoring", () => {
	test("a pop, a whoosh and a ding: the sound of the same kind wins for each event", () => {
		const sentences = new Map(
			Object.entries(SFX_TYPE_SENTENCES).map(([k, s]) => [s, mix(k)] as const),
		);
		const kinds = ["pop", "whoosh", "ding"] as const;
		for (const kind of kinds) {
			const clip = { embedding: mix(kind), features: FEATURES[kind] };
			const ranked = kinds
				.map((c) => ({
					c,
					...scoreSound(
						clip,
						{ embedding: mix(c), features: FEATURES[c] },
						kind,
						sentences,
					),
				}))
				.sort((a, b) => b.score - a.score);
			expect(ranked[0]?.c).toBe(kind);
			// the runner-up is clearly behind
			expect((ranked[0]?.score ?? 0) - (ranked[1]?.score ?? 0)).toBeGreaterThan(
				0.2,
			);
		}
	});

	test("feature similarity and type fit are 0..1 and order sounds sensibly", () => {
		expect(featureSimilarity(FEATURES.pop, FEATURES.pop)).toBeCloseTo(1, 6);
		expect(featureSimilarity(FEATURES.pop, FEATURES.whoosh)).toBeLessThan(0.4);
		const sentences = new Map(
			Object.entries(SFX_TYPE_SENTENCES).map(([k, s]) => [s, mix(k)] as const),
		);
		expect(typeFit(mix("pop"), "pop", sentences)).toBeGreaterThan(0.9);
		expect(typeFit(mix("whoosh"), "pop", sentences)).toBeLessThan(0.1);
		// a type with no sentence says nothing
		expect(typeFit(mix("pop"), "unknown", sentences)).toBe(0.5);
	});
});

describe("source order", () => {
	test.skipIf(ffmpegMissing() !== undefined)(
		"a source answers only the events the earlier ones did not, every source's answer is kept",
		async () => {
			const dir = temp();
			EVENT_KIND.clear();
			EVENT_KIND.set("event_0", "pop"); // the kit has a pop
			EVENT_KIND.set("event_1", "ding"); // only the second source has a ding
			EVENT_KIND.set("event_2", "whoosh"); // nobody has a whoosh until the AI makes one
			const asked: Record<string, number[][]> = {
				kit: [],
				capcut: [],
				online: [],
				ai: [],
			};
			const sources: SfxSource[] = [
				fixedSource("local-kit", ["pop"], asked.kit as number[][]),
				fixedSource(
					"capcut-cache",
					["ding", "pop"],
					asked.capcut as number[][],
				),
				fixedSource("online", ["click"], asked.online as number[][]),
				fixedSource("ai", ["whoosh"], asked.ai as number[][]),
			];
			const report = await matchSfx({
				events: events(["pop", "ding", "whoosh"]),
				record: RECORD,
				stem: await stemFile(dir),
				snippetDir: join(dir, "snips"),
				assetDir: join(dir, "assets"),
				sources,
				embedder: new TableEmbedder(),
				ctx: ctx(),
			});
			expect(asked.kit).toEqual([[0, 1, 2]]);
			expect(asked.capcut).toEqual([[1, 2]]);
			expect(asked.online).toEqual([[2]]);
			expect(asked.ai).toEqual([[2]]);
			expect(report.matches.map((m) => m.chosen?.source)).toEqual([
				"local-kit",
				"capcut-cache",
				"ai",
			]);
			expect(report.counts).toEqual({
				none: 0,
				"local-kit": 1,
				"capcut-cache": 1,
				online: 0,
				ai: 1,
			});
			expect(report.good).toBe(3);
			// every source's answer is recorded for the event that needed it; later sources say not_needed
			const first = report.matches[0];
			assert.ok(first);
			expect(first.tried.map((t) => [t.source, t.status])).toEqual([
				["local-kit", "ok"],
				["capcut-cache", "not_needed"],
				["online", "not_needed"],
				["ai", "not_needed"],
			]);
			const third = report.matches[2];
			assert.ok(third);
			expect(
				third.tried.map((t) => [t.source, t.status, t.best?.id ?? null]),
			).toEqual([
				["local-kit", "ok", "local-kit:pop"],
				["capcut-cache", "ok", "capcut-cache:ding"],
				["online", "ok", "online:click"],
				["ai", "ok", "ai:whoosh"],
			]);
			// runner-ups are kept for the second source of event 1 (it offered a ding and a pop)
			expect(report.matches[1]?.chosen?.runner_ups.map((r) => r.id)).toEqual([
				"capcut-cache:pop",
			]);
		},
	);

	test.skipIf(ffmpegMissing() !== undefined)(
		"nothing good enough: the best of all sources is chosen and marked not good enough; no candidate at all is null",
		async () => {
			const dir = temp();
			EVENT_KIND.clear();
			EVENT_KIND.set("event_0", "pop");
			EVENT_KIND.set("event_1", "pop");
			const sources: SfxSource[] = [
				fixedSource("local-kit", ["whoosh"], []),
				fixedSource("capcut-cache", ["pop~click@2.0"], [], {
					for_types: ["pop"],
				}),
				{
					id: "online",
					async offer() {
						return { status: "skipped", reason: "no key", candidates: [] };
					},
				},
				fixedSource("ai", ["long_pop"], [], { for_types: ["ding"] }),
			];
			const report = await matchSfx({
				events: events(["pop", "pop"]),
				record: RECORD,
				stem: await stemFile(dir),
				snippetDir: join(dir, "snips"),
				assetDir: join(dir, "assets"),
				sources,
				embedder: new TableEmbedder(),
				ctx: ctx(),
			});
			const m = report.matches[0];
			assert.ok(m);
			// pop~click@2.0 is mostly a click: audio_sim 0.45, below 0.5, still the best of what exists
			expect(m.chosen?.id).toBe("capcut-cache:pop~click@2.0");
			expect(m.chosen?.audio_sim).toBeLessThan(SFX_MATCH_RULES.good_enough);
			expect(m.chosen?.good_enough).toBe(false);
			expect(m.tried.find((t) => t.source === "online")).toMatchObject({
				status: "skipped",
				reason: "no key",
				candidates: 0,
				best: null,
			});
			// a candidate for another type does not count: the ai source had nothing for a pop
			expect(m.tried.find((t) => t.source === "ai")?.candidates).toBe(0);
			expect(report.good).toBe(0);
			expect(report.counts["capcut-cache"]).toBe(2);
		},
	);

	test.skipIf(ffmpegMissing() !== undefined)(
		"a candidate that is a whole song (long) or unreadable is dropped; a failing source does not stop the search",
		async () => {
			const dir = temp();
			EVENT_KIND.clear();
			EVENT_KIND.set("event_0", "pop");
			const report = await matchSfx({
				events: events(["pop"]),
				record: RECORD,
				stem: await stemFile(dir),
				snippetDir: join(dir, "snips"),
				assetDir: join(dir, "assets"),
				sources: [
					{
						id: "local-kit",
						async offer() {
							throw new Error("kit folder unreadable");
						},
					},
					fixedSource("capcut-cache", ["long_pop", "nothing", "pop"], []),
				],
				embedder: new TableEmbedder(),
				ctx: ctx(),
			});
			const m = report.matches[0];
			assert.ok(m);
			expect(m.tried[0]).toMatchObject({
				source: "local-kit",
				status: "failed",
				reason: "kit folder unreadable",
			});
			expect(m.chosen?.id).toBe("capcut-cache:pop");
			expect(m.tried[1]?.candidates).toBe(1);
		},
	);
});

describe("sync anchor", () => {
	const at = (
		us: number,
		anchor: Partial<SfxMatchEvent["anchor"]> = {},
	): SfxMatchEvent => ({
		...event("pop", 0),
		at_us: us,
		anchor: { what: null, type: null, offset_us: null, ...anchor },
	});
	test("the 분석 기록's own anchor wins and keeps its offset", () => {
		const a = syncAnchor(
			at(2_760_000, {
				what: 'subtitle "STAN" appears',
				type: "subtitle_in",
				offset_us: -40_000,
			}),
			RECORD,
		);
		expect(a).toMatchObject({
			kind: "caption",
			from: "analysis",
			offset_us: -40_000,
			at_us: 2_800_000,
		});
	});
	test("without one the nearest cut, caption or beat within the window is used", () => {
		expect(syncAnchor(at(3_100_000), RECORD)).toMatchObject({
			kind: "cut",
			from: "nearest",
			offset_us: 100_000,
		});
		expect(syncAnchor(at(5_000_000), RECORD)).toMatchObject({
			kind: "caption",
			offset_us: -20_000,
		});
		expect(syncAnchor(at(1_000_000), RECORD)).toMatchObject({
			kind: "beat",
			offset_us: -90_000,
		});
		expect(syncAnchor(at(9_000_000), RECORD)).toMatchObject({
			kind: "none",
			from: "none",
			at_us: null,
		});
	});
});

describe("sources that read this Mac", () => {
	test("the local kit offers only files whose sha256 matches the manifest, and the library only files that exist", async () => {
		const dir = temp();
		mkdirSync(join(dir, "kit"));
		const good = Buffer.from("good-sound");
		writeFileSync(join(dir, "kit", "a.wav"), good);
		writeFileSync(join(dir, "kit", "b.wav"), "changed");
		const row = (id: string, path: string, sha: string, extra = {}) =>
			JSON.stringify({
				id,
				name: id,
				path,
				sha256: sha,
				license: "Mixkit",
				duration: 1,
				...extra,
			});
		const manifest = join(dir, "kit", "manifest.jsonl");
		writeFileSync(
			manifest,
			[
				row("a", "a.wav", createHash("sha256").update(good).digest("hex")),
				row("b", "b.wav", "0".repeat(64)),
				row("c", "../outside.wav", "0".repeat(64)),
				row("d", "a.wav", createHash("sha256").update(good).digest("hex"), {
					duration: 90,
				}),
			].join("\n"),
		);
		const lib = join(dir, "library", "audio");
		mkdirSync(join(lib, "sfx"), { recursive: true });
		writeFileSync(join(dir, "library", "audio", "sfx", "x.wav"), "x");
		writeFileSync(
			join(lib, "index.jsonl"),
			[
				JSON.stringify({
					id: "sfx_001",
					kind: "sfx",
					name: "Pop",
					path: "audio/sfx/x.wav",
					duration: 1,
					license: "unknown",
				}),
				JSON.stringify({
					id: "sfx_002",
					kind: "sfx",
					name: "Missing",
					path: "audio/sfx/none.wav",
					duration: 1,
				}),
				JSON.stringify({
					id: "bgm_001",
					kind: "bgm",
					name: "Song",
					path: "audio/sfx/x.wav",
					duration: 1,
				}),
			].join("\n"),
		);
		const offer = await localKitSource({ manifest, libraryDirs: [lib] }).offer(
			[],
			ctx(),
		);
		expect(offer.candidates.map((c) => c.id).sort()).toEqual([
			"kit:a",
			"lib:sfx_001",
		]);
		expect(offer.reason).toContain("b: sha256 differs");
		expect(offer.candidates[0]?.resource).toMatchObject({ kind: "local-kit" });
		// a turned-off kit offers nothing, and says so by offering nothing
		expect(
			(
				await localKitSource({ manifest: null, libraryDirs: [] }).offer(
					[],
					ctx(),
				)
			).candidates,
		).toEqual([]);
	});

	test("the CapCut cache: files a draft names carry its resource id and name, unnamed small files are offered, music is not", async () => {
		const root = temp();
		const cache = join(root, "Cache", "music");
		mkdirSync(cache, { recursive: true });
		for (const f of ["aaa.mp3", "bbb.mp3", "ccc.mp3"])
			writeFileSync(join(cache, f), "x");
		writeFileSync(join(cache, "big.mp3"), Buffer.alloc(300_000));
		const drafts = join(root, "Projects", "com.lveditor.draft");
		mkdirSync(join(drafts, "d1"), { recursive: true });
		mkdirSync(join(drafts, "com.lveditor.cloud.draft_1"), { recursive: true });
		const audios = [
			{
				type: "sound",
				name: "Pop 1",
				path: "/home/other/Movies/CapCut/User Data/Cache/music/aaa.mp3",
				effect_id: "123",
				category_name: "heycan_search_sound",
				duration: 500_000,
			},
			{
				type: "music",
				name: "Short beep",
				path: "/x/Cache/music/bbb.mp3",
				music_id: "456",
				duration: 700_000,
			},
			{
				type: "music",
				name: "A song",
				path: "/x/Cache/music/big.mp3",
				music_id: "789",
				duration: 93_000_000,
			},
			{ type: "record", name: "voice", path: "/x/Cache/music/ccc.mp3" },
		];
		writeFileSync(
			join(drafts, "d1", "draft_info.json"),
			JSON.stringify({ materials: { audios } }),
		);
		writeFileSync(
			join(drafts, "com.lveditor.cloud.draft_1", "draft_info.json"),
			JSON.stringify({
				materials: {
					audios: [
						{
							type: "sound",
							name: "cloud",
							path: "/x/Cache/music/ccc.mp3",
							effect_id: "9",
						},
					],
				},
			}),
		);
		const sounds = capcutCacheSounds({ userData: root });
		const byFile = new Map(
			sounds.map((s) => [s.file.replace(`${cache}/`, ""), s]),
		);
		expect(byFile.get("aaa.mp3")).toMatchObject({
			resource_id: "effect:123",
			name: "Pop 1",
			category: "heycan_search_sound",
			named_by_draft: true,
		});
		expect(byFile.get("bbb.mp3")).toMatchObject({
			resource_id: "music:456",
			name: "Short beep",
		});
		// a long music file is not a sound effect, and a record is not one either; the cloud draft is never read
		expect(byFile.has("big.mp3")).toBe(false);
		expect(byFile.get("ccc.mp3")).toMatchObject({
			resource_id: "cache:ccc.mp3",
			named_by_draft: false,
		});
		const offer = await capcutCacheSource({ userData: root }).offer([], ctx());
		expect(
			offer.candidates.find((c) => c.id === "capcut:effect:123")?.license,
		).toContain("never redistributed");
		// no CapCut: skipped with the reason, not an error
		expect(
			await capcutCacheSource({ userData: join(root, "none") }).offer(
				[],
				ctx(),
			),
		).toMatchObject({
			status: "skipped",
			reason: "no local CapCut sound cache on this Mac",
		});
		expect(
			await capcutCacheSource({ userData: null }).offer([], ctx()),
		).toMatchObject({ status: "skipped" });
	});

	test("the online source searches once per type, scores previews and fetches only what is chosen", async () => {
		const dir = temp();
		const queries: string[] = [];
		const fetched: string[] = [];
		const item = (id: string, ms: number | null) => ({
			id,
			title: `T ${id}`,
			author: "a",
			author_url: null,
			source: "openverse",
			duration_ms: ms,
			kind: "sfx",
			file_type: "mp3",
			license: {
				id: "CC0-1.0",
				group: "cc0",
				label: "CC0",
				url: "u",
				credit: "optional",
				commercial: true,
			},
			media_url: "https://x/m",
			attribution_text: "by a",
			source_url: `https://x/${id}`,
			preview_url: "https://x/p",
			via: "Openverse",
			preview_only: false,
		});
		const search = {
			async search(req: { query: string }) {
				queries.push(req.query);
				return {
					items: [item("1", 300), item("2", 90_000)],
					page: 1,
					page_count: 1,
					total: 2,
					dropped: 0,
				};
			},
			async lookup() {
				return undefined;
			},
			async preview() {
				return { bytes: new Uint8Array([1, 2, 3]), type: "audio/mpeg" };
			},
			async fetch(it: { id: string }, out: string) {
				fetched.push(it.id);
				writeFileSync(out, "full");
				return {
					path: out,
					bytes: 4,
					record: { source: "openverse", id: it.id },
				};
			},
		};
		const src = onlineSource({
			providers: [{ id: "openverse", search: search as never }],
			dir: join(dir, "previews"),
		});
		const offer = await src.offer(events(["pop", "pop", "ding"]), ctx());
		expect(queries).toEqual(["pop sound effect", "ding sound effect"]);
		// the 90 s result is music, not scored; the same item for two types is one candidate
		expect(offer.candidates.map((c) => [c.id, c.for_types])).toEqual([
			["online:openverse:1", ["pop", "ding"]],
		]);
		const [candidate] = offer.candidates;
		assert.ok(candidate);
		expect(candidate.license).toContain("CC0-1.0");
		expect(fetched).toEqual([]);
		const whole = await src.materialize?.(
			candidate,
			join(dir, "assets"),
			ctx(),
		);
		expect(fetched).toEqual(["1"]);
		expect(whole?.record).toMatchObject({ id: "1" });
	});
});
