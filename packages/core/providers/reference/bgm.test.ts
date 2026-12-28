// 원곡 찾기 (#1428): the resolver, the upload picker, the yt-dlp provider (a stand-in program), the orchestration with
// fakes, and the aligner on a synthetic song (needs uv and the pinned ffmpeg; skipped without them). No network.
import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { onPath } from "../local.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import {
	betterPlacement,
	bgmRecord,
	bgmRecordPath,
	cluesOf,
	findBgm,
	parseBgmRecord,
	segmentStatus,
} from "./bgm.ts";
import { BgmAlignProvider } from "./bgm-align.ts";
import {
	audioArgs,
	parseSearch,
	rankUploads,
	searchArgs,
	searchQuery,
	YtDlpSongProvider,
} from "./bgm-audio.ts";
import { SongAudioCache, sha256Of, songKey } from "./bgm-cache.ts";
import {
	clueSong,
	compact,
	MusicBrainzProvider,
	normalizeTitle,
	parseRecordings,
	rankSongs,
	seedTitle,
} from "./bgm-resolve.ts";
import {
	type AlignResult,
	BGM_RECORD_SCHEMA,
	type OriginalSong,
	type ResolveRequest,
} from "./bgm-types.ts";

const ctxIn = (dir: string): RunContext => ({ workDir: dir });
function work(): string {
	return mkdtempSync(join(tmpdir(), "fc-bgm."));
}

const mb = (
	id: string,
	title: string,
	artist: string,
	date?: string,
	length = 143000,
	disambiguation = "",
) => ({
	id,
	title,
	length,
	"first-release-date": date,
	disambiguation,
	"artist-credit": [{ name: artist, joinphrase: "" }],
});

describe("title and artist comparison", () => {
	test("version words and brackets do not count; letters and digits do", () => {
		expect(normalizeTitle("Pretty Little Baby (Sped Up)")).toBe(
			"prettylittlebaby",
		);
		expect(normalizeTitle("BIRDS OF A FEATHER - Remastered 2024")).toBe(
			"birdsofafeather",
		);
		expect(compact("Connie Francis #conniefrancis")).toBe(
			"conniefrancisconniefrancis",
		);
	});
	test("a platform tag of 'original sound' is not a song", () => {
		const req: ResolveRequest = {
			platform_tag: { title: "original sound", artist: "Fixture Singer" },
			recognized: [{ title: "Pretty Little Baby", artist: "Fixture Singer" }],
			hint_text: "",
		};
		expect(seedTitle(req)?.title).toBe("Pretty Little Baby");
	});
});

describe("resolving the original", () => {
	// c258f93b1 (#1428): equal release dates pick the same representative recording in any search response order.
	test("tied release dates resolve to the same recording under result permutations", () => {
		const rows = ["c", "a", "b"].map((id) =>
			mb(id, "Example Song", "Example Band", "2024"),
		);
		for (const reverse of [false, true]) {
			const list = reverse ? rows.toReversed() : rows;
			for (let start = 0; start < list.length; start++) {
				const recordings = [...list.slice(start), ...list.slice(0, start)];
				const choices = rankSongs(
					{
						given: { title: "Example Song", artist: "Example Band" },
						recognized: [],
						hint_text: "",
					},
					parseRecordings({ recordings }),
					"Example Song",
				);
				expect(
					choices[0]?.musicbrainz_id,
					JSON.stringify(recordings.map((r) => r.id)),
				).toBe("a");
			}
		}
	});
	const found = parseRecordings({
		recordings: [
			mb("1", "Pretty Little Baby", "Connie Francis", "1962-04-01"),
			mb("2", "Pretty Little Baby", "Connie Francis", "1962"),
			mb(
				"3",
				"Pretty Little Baby (feat. Jimmy Rushing)",
				"Buck Clayton and His Orchestra & Jimmy Rushing",
				"1956",
			),
			mb("4", "Pretty Little Baby", "Someone Else", "1999", 140000, "cover"),
		],
	});
	test("a cover's artist is replaced by the artist the video's own text names, with the evidence", () => {
		const songs = rankSongs(
			{
				recognized: [{ title: "Pretty Little Baby", artist: "Fixture Singer" }],
				hint_text:
					"Pretty Little Baby - Connie Francis #prettylittlebaby #conniefrancis #fyp",
			},
			found,
			"Pretty Little Baby",
		);
		expect(songs[0]).toMatchObject({
			title: "Pretty Little Baby",
			artist: "Connie Francis",
			status: "identified",
			first_release: "1962",
		});
		expect(songs[0]?.evidence.map((e) => e.source)).toContain("text_hint");
		expect(songs[0]?.heard_as?.artist).toBe("Fixture Singer");
		// the version marked as a cover in MusicBrainz is never a candidate
		expect(songs.map((s) => s.artist)).not.toContain("Someone Else");
	});
	test("an older recording with the same title does not win on age alone", () => {
		const songs = rankSongs(
			{
				platform_tag: { title: "BIRDS OF A FEATHER", artist: "Billie Eilish" },
				recognized: [],
				hint_text: "",
			},
			parseRecordings({
				recordings: [
					mb("a", "Birds of a Feather", "An Old Band", "1972", 200000),
					mb("b", "BIRDS OF A FEATHER", "Billie Eilish", "2024-05-17", 210000),
				],
			}),
			"BIRDS OF A FEATHER",
		);
		expect(songs[0]?.artist).toBe("Billie Eilish");
		expect(songs[0]?.status).toBe("identified");
		expect(songs[1]?.artist).toBe("An Old Band");
		expect(songs[1]?.status).toBe("candidate");
	});
	test("only what recognition heard is a candidate, not identified", () => {
		const songs = rankSongs(
			{
				recognized: [{ title: "Pretty Little Baby", artist: "Connie Francis" }],
				hint_text: "",
			},
			found,
			"Pretty Little Baby",
		);
		expect(songs[0]).toMatchObject({
			artist: "Connie Francis",
			status: "candidate",
		});
	});
	test("a person's answer wins; with no recording at all the clue is a candidate song", () => {
		const given = rankSongs(
			{
				given: { title: "Pretty Little Baby", artist: "Buck Clayton" },
				recognized: [],
				hint_text: "",
			},
			found,
			"Pretty Little Baby",
		);
		expect(given[0]?.artist).toContain("Buck Clayton");
		expect(given[0]?.status).toBe("identified");
		const guess = clueSong({
			recognized: [{ title: "Unknown Song", artist: "Nobody" }],
			hint_text: "",
		});
		expect(guess).toMatchObject({ title: "Unknown Song", status: "candidate" });
		expect(clueSong({ recognized: [], hint_text: "x" })).toBeUndefined();
	});
	test("the provider waits and retries when MusicBrainz says too fast, and names itself generically", async () => {
		const waits: number[] = [];
		const seen: { url: string; agent: string }[] = [];
		let n = 0;
		const fakeFetch = (async (
			url: string,
			init: { headers: { [k: string]: string } },
		) => {
			seen.push({ url, agent: init.headers["User-Agent"] ?? "" });
			n++;
			if (n === 1) return new Response("busy", { status: 503 });
			return Response.json({
				recordings: [mb("1", "Pretty Little Baby", "Connie Francis", "1962")],
			});
		}) as unknown as typeof fetch;
		const p = new MusicBrainzProvider(
			fakeFetch,
			async (ms) => void waits.push(ms),
		);
		const songs = await p.resolve(
			{
				recognized: [{ title: "Pretty Little Baby" }],
				hint_text: "Connie Francis",
			},
			ctxIn(work()),
		);
		expect(songs[0]?.artist).toBe("Connie Francis");
		expect(waits).toContain(3000);
		expect(seen[0]?.url).toContain("musicbrainz.org/ws/2/recording");
		expect(seen[0]?.agent).toMatch(/^Fishcut-open-source-video-editor/);
		expect(seen[0]?.agent).not.toMatch(/@|seungwon|aiden/i);
	});
});

describe("choosing and downloading the audio", () => {
	const entries = parseSearch(
		[
			JSON.stringify({
				id: "AAAAAAAAAAA",
				title: "Connie Francis - Pretty Little Baby (Sped Up)",
				channel: "x",
				duration: 120,
			}),
			JSON.stringify({
				id: "BBBBBBBBBBB",
				title: "Pretty Little Baby cover by someone",
				channel: "y",
				duration: 150,
			}),
			JSON.stringify({
				id: "CCCCCCCCCCC",
				title: "Connie Francis - Pretty Little Baby (Official Audio)",
				channel: "Connie Francis - Official",
				duration: 143,
			}),
			JSON.stringify({
				id: "DDDDDDDDDDD",
				title: "Connie Francis - Pretty Little Baby (Official Video)",
				channel: "ConnieFrancisVEVO",
				duration: 260,
			}),
			"not json",
			JSON.stringify({
				id: "bad id",
				title: "Pretty Little Baby",
				duration: 143,
			}),
		].join("\n"),
	);
	test("a version of the song, a wrong length and a bad id never win", () => {
		expect(entries.map((e) => e.id)).toEqual([
			"AAAAAAAAAAA",
			"BBBBBBBBBBB",
			"CCCCCCCCCCC",
			"DDDDDDDDDDD",
		]);
		const { picks, rejected } = rankUploads(
			{
				title: "Pretty Little Baby",
				artist: "Connie Francis",
				length_ms: 143000,
			},
			entries,
		);
		expect(picks.map((p) => p.entry.id)).toEqual(["CCCCCCCCCCC"]);
		expect(rejected.join("\n")).toContain("a version of the song");
		expect(rejected.join("\n")).toContain(
			"260 s against the recording's 143 s",
		);
	});
	test("the argument lists ignore the user's yt-dlp config, take no cookies and put the link after --", () => {
		for (const args of [
			searchArgs(searchQuery({ title: "T", artist: "A" })),
			audioArgs("CCCCCCCCCCC", "/tmp/w"),
		]) {
			expect(args).toContain("--ignore-config");
			expect(args.join(" ")).not.toMatch(/cookies|--username|--password/);
			const dd = args.indexOf("--");
			expect(dd).toBeGreaterThan(0);
			expect(args.slice(dd + 1)).toHaveLength(1);
			expect(args.slice(0, dd)).not.toContain(args[dd + 1] as string);
		}
		expect(searchQuery({ title: "x\u001b[2J y", artist: "A" })).not.toContain(
			"\u001b",
		);
	});
	test("the provider searches, downloads the best upload and retries once on a transient refusal", async () => {
		const dir = work();
		const program = join(dir, "fake-yt-dlp.sh");
		const counter = join(dir, "tries");
		writeFileSync(
			program,
			`#!/bin/bash
args=("$@")
case "$1" in
  --version) echo 2099.01.01; exit 0;;
esac
for a in "$@"; do
  case "$a" in
    ytsearch*) printf '%s\\n' '{"id":"CCCCCCCCCCC","title":"Connie Francis - Pretty Little Baby (Official Audio)","channel":"Connie Francis - Official","duration":143}'; exit 0;;
  esac
done
n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"
if [ "$n" = 1 ]; then echo "ERROR: HTTP Error 403: Forbidden" >&2; exit 1; fi
out=""
for ((i=0;i<\${#args[@]};i++)); do [ "\${args[$i]}" = "-o" ] && out="\${args[$((i+1))]}"; done
base="\${out%.%(ext)s}"
printf 'audio' > "$base.mp3"
printf '{"channel":"Connie Francis - Official","duration":143.2}' > "$base.info.json"
`,
		);
		chmodSync(program, 0o755);
		const p = new YtDlpSongProvider(program);
		const got = await p.fetch(
			{
				song: {
					title: "Pretty Little Baby",
					artist: "Connie Francis",
					status: "identified",
					evidence: [],
					length_ms: 143000,
				},
			},
			ctxIn(dir),
		);
		expect(got.source_url).toBe("https://www.youtube.com/watch?v=CCCCCCCCCCC");
		expect(got.file).toBe(join(dir, "original.mp3"));
		expect(got.tool).toEqual({ name: "yt-dlp", version: "2099.01.01" });
		expect(got.picked_by.join(" ")).toContain("length 143 s");
		expect(await p.available()).toEqual({ ok: true });
		rmSync(dir, { recursive: true, force: true });
	});
});

const placed = (over: Partial<AlignResult> = {}): AlignResult => ({
	label: "mix",
	method: "chroma-xcorr",
	speed: 1,
	speed_mode: "resample",
	pitch_shift_semitones: 0,
	origin_us: 2_000_000,
	ref_start_us: 0,
	ref_end_us: 10_000_000,
	original_start_us: 2_000_000,
	original_end_us: 12_000_000,
	original_duration_us: 200_000_000,
	score: 0.9,
	margin: 0.2,
	confidence: 0.95,
	runner_up: null,
	candidates: [],
	usage: {
		basis: "test",
		gain_db: -3,
		fade_in_us: 0,
		fade_out_us: 0,
		ducking: [],
		curve: [],
	},
	...over,
});

describe("the whole search with fakes", () => {
	const song = (
		artist: string,
		status: OriginalSong["status"],
	): OriginalSong => ({
		title: "Pretty Little Baby",
		artist,
		status,
		evidence: [],
		length_ms: 143000,
	});
	const audio = (dir: string) => ({
		fetch: async (req: { song: OriginalSong }, c: RunContext) => ({
			file: join(c.workDir, "original.mp3"),
			source_url: `https://www.youtube.com/watch?v=${req.song.artist.slice(0, 11).padEnd(11, "x")}`,
			source_title: "t",
			source_channel: null,
			duration_s: 143,
			picked_by: ["test"],
			skipped: [],
			tool: { name: "yt-dlp", version: "1" },
		}),
		_dir: dir,
	});

	test("recognition is retried with backoff on a rate limit, and a cover resolves to the original", async () => {
		const dir = work();
		const waits: number[] = [];
		let tries = 0;
		const found = await findBgm(
			{
				reference_id: "r",
				sounds: [{ label: "mix", file: "/x.wav" }],
				heard: null,
				hint_text: "Pretty Little Baby - Connie Francis",
				speech: [],
			},
			{
				resolver: {
					resolve: async (req) =>
						req.recognized[0]?.artist === "Fixture Singer"
							? [
									song("Connie Francis", "identified"),
									song("Other", "candidate"),
								]
							: [],
				},
				audio: audio(dir),
				aligner: {
					align: async () => placed({ method: "chroma-dtw", confidence: 0.05 }),
				},
				recognize: async () => {
					if (++tries < 3)
						throw new ProviderError("rate_limited", "slow down", true);
					return [
						{
							matched: true,
							title: "Pretty Little Baby",
							artist: "Fixture Singer",
						},
					];
				},
				sleep: async (ms) => void waits.push(ms),
			},
			ctxIn(dir),
		);
		expect(waits).toEqual([3000, 9000]);
		expect(found.song?.artist).toBe("Connie Francis");
		// the song was named by evidence, so a weak cover placement does not send the search to the next recording
		expect(found.trail.filter((t) => t.startsWith("candidate ")).length).toBe(
			2,
		); // "candidate 1: ..." and "candidate 1 placed ..."
		expect(found.trail.join("\n")).not.toContain("candidate 2");
		const rec = bgmRecord(found, {
			reference_id: "r",
			asset_id: "a",
			path: "p",
			sha256: "h",
			bytes: 1,
			duration_us: 143_000_000,
		});
		expect(rec.song.status).toBe("identified");
		expect(rec.segment?.status).toBe("unconfirmed");
		expect(rec.audio?.asset_id).toBe("a");
		expect(parseBgmRecord(JSON.stringify(rec))?.schema).toBe(BGM_RECORD_SCHEMA);
		expect(parseBgmRecord("{}")).toBeNull();
		rmSync(dir, { recursive: true, force: true });
	});

	test("an exact find on the second candidate replaces a weak first placement; a cover placement never does", async () => {
		const dir = work();
		const first = placed({ method: "chroma-dtw", confidence: 0.3 });
		expect(betterPlacement(placed({ confidence: 0.8 }), first)).toBe(true);
		expect(
			betterPlacement(
				placed({ method: "chroma-dtw", confidence: 0.45 }),
				first,
			),
		).toBe(false);
		expect(betterPlacement(placed({ confidence: 0.4 }), first)).toBe(false);
		let n = 0;
		const found = await findBgm(
			{
				reference_id: null,
				sounds: [{ label: "mix", file: "/x.wav" }],
				heard: null,
				hint_text: "",
				speech: [],
				platform_tag: { title: "X", artist: "Y" },
			},
			{
				resolver: {
					resolve: async () => [
						song("First", "candidate"),
						song("Second", "candidate"),
					],
				},
				audio: audio(dir),
				aligner: {
					align: async () => (++n === 1 ? first : placed({ confidence: 0.9 })),
				},
			},
			ctxIn(dir),
		);
		expect(found.song?.artist).toBe("Second");
		expect(found.align?.confidence).toBe(0.9);
		rmSync(dir, { recursive: true, force: true });
	});

	test("nothing named the music: not identified, and no audio is looked for", async () => {
		const dir = work();
		const found = await findBgm(
			{
				reference_id: null,
				sounds: [{ label: "mix", file: "/x.wav" }],
				heard: [{ matched: false }],
				hint_text: "",
				speech: [],
			},
			{
				resolver: { resolve: async () => [] },
				audio: {
					fetch: async () => {
						throw new Error("must not be called");
					},
				},
				aligner: { align: async () => placed() },
			},
			ctxIn(dir),
		);
		expect(found.song).toBeNull();
		const rec = bgmRecord(found, {
			reference_id: null,
			asset_id: null,
			path: null,
			sha256: null,
			bytes: null,
			duration_us: 0,
		});
		expect(rec.song.status).toBe("unidentified");
		expect(rec.segment).toBeNull();
		rmSync(dir, { recursive: true, force: true });
	});

	test("status words and paths", () => {
		expect([0.7, 0.4, 0.1].map(segmentStatus)).toEqual([
			"confirmed",
			"candidate",
			"unconfirmed",
		]);
		expect(bgmRecordPath("asset_1")).toBe(
			"analysis/references/asset_1/bgm/bgm.json",
		);
		expect(() => bgmRecordPath("../x")).toThrow();
		expect(
			cluesOf([
				{ matched: true, title: "A", artist: "x" },
				{ matched: true, title: "B" },
				{ matched: true, title: "A", artist: "x" },
				{ matched: false },
			])[0]?.title,
		).toBe("A");
	});
});

// A synthetic song: seeded chords and a melody, cut at a known place and speed with noise (the aligner's contract).
function synthSong(seconds: number, seed: number, rate = 22050): Float32Array {
	let s = seed >>> 0;
	const rnd = () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
	const x = new Float32Array(Math.floor(seconds * rate));
	let pos = 0;
	while (pos < seconds) {
		const len = [0.4, 0.6, 0.8][Math.floor(rnd() * 3)] as number;
		const root = 110 * 2 ** (Math.floor(rnd() * 12) / 12);
		const notes = [
			root,
			root * 2 ** ((rnd() < 0.5 ? 3 : 4) / 12),
			root * 2 ** (7 / 12),
			root * 4 * 2 ** (Math.floor(rnd() * 12) / 12),
		];
		const a = Math.floor(pos * rate);
		const b = Math.min(x.length, Math.floor((pos + len) * rate));
		for (let i = a; i < b; i++) {
			const t = (i - a) / rate;
			const env = Math.min(1, t * 40) * Math.exp(-t * 2);
			let v = 0;
			notes.forEach((f, k) => {
				v +=
					(k === 3 ? 0.5 : 0.3) *
					(Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t));
			});
			x[i] = (x[i] ?? 0) + env * v;
		}
		pos += len;
	}
	const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-9);
	return x.map((v) => (v / peak) * 0.8);
}

function wav(file: string, x: Float32Array, rate = 22050): void {
	const data = Buffer.alloc(44 + x.length * 2);
	data.write("RIFF", 0);
	data.writeUInt32LE(36 + x.length * 2, 4);
	data.write("WAVEfmt ", 8);
	data.writeUInt32LE(16, 16);
	data.writeUInt16LE(1, 20);
	data.writeUInt16LE(1, 22);
	data.writeUInt32LE(rate, 24);
	data.writeUInt32LE(rate * 2, 28);
	data.writeUInt16LE(2, 32);
	data.writeUInt16LE(16, 34);
	data.write("data", 36);
	data.writeUInt32LE(x.length * 2, 40);
	for (let i = 0; i < x.length; i++)
		data.writeInt16LE(
			Math.round(Math.max(-1, Math.min(1, x[i] ?? 0)) * 32767),
			44 + i * 2,
		);
	writeFileSync(file, data);
}

const aligner = new BgmAlignProvider();
describe("the original's audio kept by its sha256 (#1469)", () => {
	const song: OriginalSong = {
		title: "Pretty Little Baby",
		artist: "Connie Francis",
		status: "identified",
		evidence: [],
		musicbrainz_id: "mbid-1",
	};
	const input = {
		reference_id: "r",
		sounds: [{ label: "mix", file: "/x.wav" }],
		heard: null,
		hint_text: "",
		speech: [],
		platform_tag: { title: "X", artist: "Y" },
	};
	/** A fake search that writes a file whose bytes are `bytes` and counts its calls. */
	const downloader = (bytes: string) => {
		const calls = { n: 0 };
		return {
			calls,
			audio: {
				fetch: async (_req: unknown, c: RunContext) => {
					calls.n++;
					const file = join(c.workDir, "original.mp3");
					writeFileSync(file, bytes);
					return {
						file,
						source_url: "https://www.youtube.com/watch?v=AAAAAAAAAAA",
						source_title: "t",
						source_channel: null,
						duration_s: 143,
						picked_by: ["test"],
						skipped: [],
						tool: { name: "yt-dlp", version: "1" },
					};
				},
			},
		};
	};
	const record = (found: Awaited<ReturnType<typeof findBgm>>) =>
		bgmRecord(found, {
			reference_id: "r",
			asset_id: null,
			path: null,
			sha256: null,
			bytes: null,
			duration_us: 1,
		});

	// c4b414521 (#1469): title and MusicBrainz lookups of cached audio both require the original exact bytes.
	test("every one-byte change to stored audio invalidates both lookup keys", () => {
		const dir = work();
		try {
			const cache = new SongAudioCache(join(dir, "cache"));
			const file = join(dir, "sample.mp3");
			const bytes = Buffer.from("generated sample for audio cache");
			writeFileSync(file, bytes);
			cache.store(song, {
				file,
				source_url: "",
				source_title: "sample",
				source_channel: null,
				duration_s: 1,
				picked_by: [],
				skipped: [],
				tool: { name: "fake", version: "1" },
			});
			const hit = cache.lookup(song);
			if (!hit) throw new Error("original audio missing");
			const alias = { title: song.title, artist: song.artist };
			for (let i = 0; i < bytes.length; i++) {
				const changed = Buffer.from(bytes);
				changed[i] = (bytes[i] ?? 0) ^ 1;
				writeFileSync(hit.file, changed);
				expect(cache.lookup(song), String(i)).toBeNull();
				expect(cache.lookup(alias), String(i)).toBeNull();
			}
			writeFileSync(hit.file, bytes);
			expect(cache.lookup(alias)?.file).toBe(hit.file);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a miss downloads and keeps the file; the next run is served from the cache with the same bytes", async () => {
		const dir = work();
		const cache = new SongAudioCache(join(dir, "cache"));
		const d = downloader("first upload");
		const deps = {
			resolver: { resolve: async () => [song] },
			audio: d.audio,
			aligner: { align: async () => placed() },
			cache,
		};
		const one = await findBgm(input, deps, ctxIn(dir));
		expect(d.calls.n).toBe(1);
		expect(record(one).audio?.origin).toBe("download");
		const key = sha256Of(one.audio?.file ?? "");
		// the search would now give other bytes, but the cache answers first
		const d2 = downloader("another encode");
		const two = await findBgm(
			input,
			{ ...deps, audio: d2.audio },
			ctxIn(work()),
		);
		expect(d2.calls.n).toBe(0);
		expect(record(two).audio?.origin).toBe("cache");
		expect(sha256Of(two.audio?.file ?? "")).toBe(key);
		expect(two.trail.join("\n")).toContain("reused from the cache");
		// the song is found by its title and artist too, without the MusicBrainz id
		expect(
			cache.lookup({ title: song.title, artist: song.artist }),
		).not.toBeNull();
		expect(songKey(song)).toBe("mb:mbid-1");
		rmSync(dir, { recursive: true, force: true });
	});

	test("a cached file whose bytes changed is a miss, never served", async () => {
		const dir = work();
		const cache = new SongAudioCache(join(dir, "cache"));
		const d = downloader("original bytes");
		await findBgm(
			input,
			{
				resolver: { resolve: async () => [song] },
				audio: d.audio,
				aligner: { align: async () => placed() },
				cache,
			},
			ctxIn(dir),
		);
		const hit = cache.lookup(song);
		expect(hit).not.toBeNull();
		writeFileSync(hit?.file ?? "", "damaged");
		expect(cache.lookup(song)).toBeNull();
		rmSync(dir, { recursive: true, force: true });
	});

	test("a supplied file with the right sha256 is used and nothing is searched; the record says supplied", async () => {
		const dir = work();
		const file = join(dir, "pinned.mp3");
		writeFileSync(file, "pinned bytes");
		const sha256 = sha256Of(file);
		const d = downloader("search result");
		const found = await findBgm(
			input,
			{
				resolver: { resolve: async () => [song] },
				audio: d.audio,
				aligner: { align: async () => placed() },
				cache: new SongAudioCache(join(dir, "cache")),
				supplied: { file, sha256, source_url: "https://example.test/a" },
			},
			ctxIn(dir),
		);
		expect(d.calls.n).toBe(0);
		expect(sha256Of(found.audio?.file ?? "")).toBe(sha256);
		expect(record(found).audio?.origin).toBe("supplied");
		expect(record(found).audio?.source_url).toBe("https://example.test/a");
		rmSync(dir, { recursive: true, force: true });
	});

	test("a supplied file with the wrong sha256 is refused before any search", async () => {
		const dir = work();
		const file = join(dir, "pinned.mp3");
		writeFileSync(file, "pinned bytes");
		const d = downloader("search result");
		let resolved = false;
		await expect(
			findBgm(
				input,
				{
					resolver: {
						resolve: async () => {
							resolved = true;
							return [song];
						},
					},
					audio: d.audio,
					aligner: { align: async () => placed() },
					supplied: { file, sha256: "0".repeat(64) },
				},
				ctxIn(dir),
			),
		).rejects.toMatchObject({ code: "sha256_mismatch" });
		expect(resolved).toBe(false);
		expect(d.calls.n).toBe(0);
		expect(existsSync(file)).toBe(true);
		rmSync(dir, { recursive: true, force: true });
	});
});

describe("the aligner on a synthetic song", () => {
	test.skipIf(!onPath("uv") || ffmpegMissing() !== undefined)(
		"recovers the start within 50 ms and the speed within 0.02 through noise",
		async () => {
			const dir = work();
			const rate = 22050;
			const orig = synthSong(75, 11);
			const speed = 1.15;
			const startS = 24.3;
			const ref = new Float32Array(Math.floor(12 * rate));
			let s = 5;
			const rnd = () => {
				s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
				return s / 2 ** 32 - 0.5;
			};
			for (let i = 0; i < ref.length; i++) {
				const p = startS * rate + i * speed;
				const k = Math.floor(p);
				const f = p - k;
				ref[i] =
					(orig[k] ?? 0) * (1 - f) + (orig[k + 1] ?? 0) * f + rnd() * 0.3;
			}
			wav(join(dir, "orig.wav"), orig);
			wav(join(dir, "ref.wav"), ref);
			mkdirSync(join(dir, "w"));
			const got = await aligner.align(
				{
					original: join(dir, "orig.wav"),
					references: [{ label: "mix", file: join(dir, "ref.wav") }],
					speech: [],
				},
				ctxIn(join(dir, "w")),
			);
			expect(got.method).toBe("chroma-xcorr");
			expect(Math.abs(got.original_start_us / 1e6 - startS)).toBeLessThan(0.05);
			expect(Math.abs(got.speed - speed)).toBeLessThan(0.02);
			expect(got.confidence).toBeGreaterThan(0.6);
			expect(segmentStatus(got.confidence)).toBe("confirmed");
			rmSync(dir, { recursive: true, force: true });
		},
		120_000,
	);
});
