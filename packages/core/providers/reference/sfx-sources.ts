// The four places 효과음 맞춤 (sfx-match.ts) looks in, in the order decided on 2026-11-18:
//   local-kit     sounds on this Mac that Fishcut already knows: the shared library's index (files that are here) and
//                 the machine-local kit (`~/.fishcut/library/sfx-local`, read through scripts/tools/local-sounds.json;
//                 Mixkit sounds may not be redistributed, so nothing here ever copies a file out of the kit)
//   capcut-cache  sound effects CapCut itself downloaded to this Mac's cache. Only files already there, referenced by
//                 their CapCut resource id and never copied (packages/core/capcut/README.md). The cache holds the audio as
//                 `Cache/music/<hash>.mp3` and names it nowhere; the drafts on this Mac name the ones they used
//                 (`materials.audios[]`: name, effect_id or music_id, category), so those fields are read from the
//                 drafts, read only. Cached files no draft names are still offered, as `cache:<hash>`.
//   online        Openverse (keyless) and Freesound (key from the key service) through the 소리 검색 providers, one
//                 query per sound type, scored on the 미리듣기; the chosen one is fetched whole afterwards
//   ai            a local generator (Stable Audio 3), only when it is installed and the earlier sources were not enough
// Each source answers "skipped" with a reason when it cannot work here, so the report says what happened.

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { libraryAudioFile } from "../../addons/index.ts";
import { sha256FileSync } from "../../file-hash.ts";
import { PROGRAM_ROOT } from "../../program-root.ts";
import type {
	AudioSearch,
	AudioSearchItem,
	AudioSearchRequest,
} from "../audio/search.ts";
import { DEFAULT_LICENSES } from "../audio/search.ts";
import type { RunContext } from "../provider.ts";
import { insideDir, safeExt, safeJoin, safeName } from "./safe-name.ts";
import {
	SFX_MATCH_RULES,
	type SfxMatchEvent,
	type SfxSource,
	type SoundCandidate,
	type SourceOffer,
} from "./sfx-match.ts";

const json = (line: string): { [key: string]: unknown } | undefined => {
	try {
		const v = JSON.parse(line);
		return typeof v === "object" && v !== null && !Array.isArray(v)
			? v
			: undefined;
	} catch {
		return undefined;
	}
};
const text = (v: unknown): string => (typeof v === "string" ? v : "");

// ---- 1. the local kit and the shared library ---------------------------------------------------------------------------

/** The file names, env names and defaults of the machine-local kit (one source of truth, also read by local_sounds.py). */
function localSoundsConfig(): {
	env: string;
	homeEnv: string;
	home: string;
	default: string;
} {
	return JSON.parse(
		readFileSync(join(PROGRAM_ROOT, "scripts/tools/local-sounds.json"), "utf8"),
	);
}

/** The kit's manifest file, or null when this Mac has it turned off (the env value is empty). */
export function localKitManifest(
	env: NodeJS.ProcessEnv = process.env,
): string | null {
	const c = localSoundsConfig();
	if (c.env in env) return env[c.env] ? resolve(env[c.env] as string) : null;
	const home = env[c.homeEnv]
		? resolve(env[c.homeEnv] as string)
		: join(homedir(), c.home);
	return join(home, c.default);
}

export interface LocalKitOptions {
	/** The kit's `manifest.jsonl`; null turns the kit off. */
	readonly manifest: string | null;
	/**
	 * Audio folders of the shared library (each with an `index.jsonl`); only files that exist are offered. A row's file
	 * is looked up like the daemon's library (libraryAudioFile: the audio-pack addon, then next to the index).
	 */
	readonly libraryDirs: readonly string[];
}

export function localKitSource(opts: LocalKitOptions): SfxSource {
	return {
		id: "local-kit",
		async offer(): Promise<SourceOffer> {
			const out: SoundCandidate[] = [];
			const notes: string[] = [];
			const max = SFX_MATCH_RULES.max_candidate_s;
			if (opts.manifest && existsSync(opts.manifest)) {
				const dir = resolve(opts.manifest, "..");
				for (const line of readFileSync(opts.manifest, "utf8").split("\n")) {
					const row = line.trim() ? json(line) : undefined;
					if (!row) continue;
					const id = text(row.id);
					const rel = text(row.path);
					const file = rel && !isAbsolute(rel) ? resolve(dir, rel) : "";
					if (!id || !file.startsWith(`${dir}/`) || !existsSync(file)) continue;
					if (typeof row.duration === "number" && row.duration > max) continue;
					if (row.kind !== undefined && row.kind !== "sfx") continue;
					// the manifest pins every file; a changed file is not offered
					if (text(row.sha256) !== sha256FileSync(file)) {
						notes.push(`${id}: sha256 differs from the manifest`);
						continue;
					}
					out.push({
						id: `kit:${id}`,
						source: "local-kit",
						label: text(row.name) || id,
						file,
						license: text(row.license) || "unknown",
						resource: { kind: "local-kit", id, path: file },
					});
				}
			}
			for (const dir of opts.libraryDirs) {
				const index = join(dir, "index.jsonl");
				if (!existsSync(index)) continue;
				for (const line of readFileSync(index, "utf8").split("\n")) {
					const row = line.trim() ? json(line) : undefined;
					if (row?.kind !== "sfx" || row.tier === "never") continue;
					const id = text(row.id);
					const rel = text(row.path);
					const file = rel ? libraryAudioFile(dir, rel) : undefined;
					if (!id || !file || out.some((c) => c.id === `lib:${id}`)) continue;
					if (typeof row.duration === "number" && row.duration > max) continue;
					out.push({
						id: `lib:${id}`,
						source: "local-kit",
						label: text(row.name) || id,
						file,
						license: text(row.license) || "unknown",
						resource: { kind: "library", id, path: file },
					});
				}
			}
			return {
				status: "ok",
				...(notes.length > 0 ? { reason: notes.join("; ") } : {}),
				candidates: out,
			};
		},
	};
}

// ---- 2. CapCut's own cache ---------------------------------------------------------------------------------------------

export const CAPCUT_CACHE_LICENSE =
	"CapCut resource in this Mac's CapCut cache (local use only; never redistributed)";

export interface CapcutCacheOptions {
	/** CapCut's `User Data` folder; null when CapCut is not installed. Tests point it at a folder of their own. */
	readonly userData: string | null;
	/** Cached files no draft names are offered when their size is at most this (a short sound; music is megabytes). */
	readonly unnamedMaxBytes?: number;
	/** Drafts larger than this are skipped (the first full scan of a real folder took minutes). */
	readonly draftMaxBytes?: number;
}

export interface CapcutSound {
	readonly file: string;
	/** `effect:<effect_id>`, `music:<music_id>` or `cache:<file name>`. */
	readonly resource_id: string;
	readonly name: string | null;
	readonly category: string | null;
	readonly duration_us: number | null;
	readonly named_by_draft: boolean;
}

/**
 * Sound effects in CapCut's cache: the files of `Cache/music/` that a local draft uses as a `sound` (or as a short
 * `music`), with their name and resource id from the draft, plus the small cached files no draft names. Reads
 * `draft_info.json` of the drafts under `Projects/com.lveditor.draft/` (never the cloud drafts), only the audio
 * materials' `type`, `name`, `path`, ids, `category_name` and `duration`.
 */
export function capcutCacheSounds(opts: CapcutCacheOptions): CapcutSound[] {
	if (!opts.userData) return [];
	const cache = join(opts.userData, "Cache", "music");
	if (!existsSync(cache)) return [];
	const found = new Map<string, CapcutSound>();
	const drafts = join(opts.userData, "Projects", "com.lveditor.draft");
	if (existsSync(drafts)) {
		for (const d of readdirSync(drafts)) {
			if (d.startsWith("com.lveditor.cloud")) continue;
			const info = join(drafts, d, "draft_info.json");
			try {
				if (
					!statSync(info).isFile() ||
					statSync(info).size > (opts.draftMaxBytes ?? 30_000_000)
				)
					continue;
				const doc = JSON.parse(readFileSync(info, "utf8")) as {
					materials?: { audios?: { [key: string]: unknown }[] };
				};
				for (const a of doc.materials?.audios ?? []) {
					const type = text(a.type);
					const path = text(a.path);
					if (
						(type !== "sound" && type !== "music") ||
						!path.includes("/Cache/music/")
					)
						continue;
					const duration = typeof a.duration === "number" ? a.duration : null;
					if (
						type === "music" &&
						(duration === null ||
							duration > SFX_MATCH_RULES.max_candidate_s * 1e6)
					)
						continue;
					// the draft may come from another Mac: the file name resolves under this Mac's cache
					const name = basename(path);
					if (!/^[A-Za-z0-9_.-]+$/.test(name) || name.startsWith(".")) continue;
					const file = insideDir(cache, join(cache, name));
					if (!existsSync(file) || !statSync(file).isFile() || found.has(file))
						continue;
					const effect = text(a.effect_id);
					const music = text(a.music_id);
					found.set(file, {
						file,
						resource_id: effect
							? `effect:${effect}`
							: music
								? `music:${music}`
								: `cache:${basename(path)}`,
						name: text(a.name) || null,
						category: text(a.category_name) || null,
						duration_us: duration,
						named_by_draft: true,
					});
				}
			} catch {
				// a draft that cannot be read (encrypted, half-written) names nothing
			}
		}
	}
	const small = opts.unnamedMaxBytes ?? 200_000;
	for (const f of readdirSync(cache)) {
		const file = join(cache, f);
		if (found.has(file) || !f.toLowerCase().endsWith(".mp3")) continue;
		try {
			if (statSync(file).size > small) continue;
		} catch {
			continue;
		}
		found.set(file, {
			file,
			resource_id: `cache:${f}`,
			name: null,
			category: null,
			duration_us: null,
			named_by_draft: false,
		});
	}
	return [...found.values()];
}

export function capcutCacheSource(opts: CapcutCacheOptions): SfxSource {
	return {
		id: "capcut-cache",
		async offer(): Promise<SourceOffer> {
			if (!opts.userData || !existsSync(join(opts.userData, "Cache", "music")))
				return {
					status: "skipped",
					reason: "no local CapCut sound cache on this Mac",
					candidates: [],
				};
			const sounds = capcutCacheSounds(opts);
			if (sounds.length === 0)
				return {
					status: "skipped",
					reason: "no local CapCut SFX in the cache",
					candidates: [],
				};
			return {
				status: "ok",
				candidates: sounds.map((s) => ({
					id: `capcut:${s.resource_id}`,
					source: "capcut-cache" as const,
					label:
						s.name ??
						`CapCut cached sound ${basename(s.file, ".mp3").slice(0, 8)}`,
					file: s.file,
					license: CAPCUT_CACHE_LICENSE,
					resource: {
						kind: "capcut-cache",
						resource_id: s.resource_id,
						path: s.file,
						name: s.name,
						category: s.category,
						duration_us: s.duration_us,
					},
				})),
			};
		},
	};
}

// ---- 3. Freesound and Openverse ----------------------------------------------------------------------------------------

export interface OnlineProvider {
	/** `openverse`, `freesound`. */
	readonly id: string;
	readonly search: AudioSearch;
}

export interface OnlineOptions {
	readonly providers: readonly OnlineProvider[];
	/** Where previews are written while scoring. */
	readonly dir: string;
	/** Results scored per provider and type. */
	readonly perQuery?: number;
}

/** The search sentence for a sound type. */
export function onlineQuery(type: string): string {
	return type === "unknown" ? "sound effect" : `${type} sound effect`;
}

export function onlineSource(opts: OnlineOptions): SfxSource {
	const items = new Map<
		string,
		{ provider: OnlineProvider; item: AudioSearchItem }
	>();
	return {
		id: "online",
		async offer(events, ctx): Promise<SourceOffer> {
			if (opts.providers.length === 0)
				return {
					status: "skipped",
					reason: "no sound search provider is registered",
					candidates: [],
				};
			mkdirSync(opts.dir, { recursive: true });
			const out: SoundCandidate[] = [];
			const problems: string[] = [];
			const types = [...new Set(events.map((e) => e.type))];
			for (const provider of opts.providers) {
				for (const type of types) {
					const req: AudioSearchRequest = {
						query: onlineQuery(type),
						kind: "sfx",
						licenses: DEFAULT_LICENSES,
						page: 1,
					};
					try {
						const page = await provider.search.search(
							req,
							ctx.signal ? { signal: ctx.signal } : {},
						);
						const short = page.items
							.filter(
								(i) =>
									i.duration_ms === null ||
									i.duration_ms <= SFX_MATCH_RULES.max_candidate_s * 1000,
							)
							.slice(0, opts.perQuery ?? 8);
						for (const item of short) {
							const id = `online:${provider.id}:${item.id}`;
							const existing = out.find((c) => c.id === id);
							if (existing) {
								(existing.for_types as string[]).push(type);
								continue;
							}
							try {
								const got = await provider.search.preview(
									item,
									ctx.signal ? { signal: ctx.signal } : {},
								);
								const ext = got.type.includes("wav")
									? "wav"
									: got.type.includes("ogg")
										? "ogg"
										: "mp3";
								const file = safeJoin(
									opts.dir,
									`${createHash("sha1").update(id).digest("hex").slice(0, 16)}.${ext}`,
								);
								writeFileSync(file, got.bytes);
								items.set(id, { provider, item });
								out.push({
									id,
									source: "online",
									label: item.title,
									file,
									license: `${item.license.label} (${item.license.id}); ${item.attribution_text}`,
									resource: {
										kind: "audio-search",
										provider: provider.id,
										item_id: item.id,
										source_url: item.source_url,
										query: req.query,
									},
									for_types: [type],
								});
							} catch (error) {
								if (ctx.signal?.aborted) throw error;
								problems.push(
									`${provider.id} preview ${item.id}: ${(error as Error).message}`,
								);
							}
						}
					} catch (error) {
						if (ctx.signal?.aborted) throw error;
						problems.push(
							`${provider.id} "${req.query}": ${(error as Error).message}`,
						);
					}
				}
			}
			return {
				status: out.length > 0 || problems.length === 0 ? "ok" : "failed",
				...(problems.length > 0
					? { reason: problems.slice(0, 4).join("; ") }
					: {}),
				candidates: out,
			};
		},
		async materialize(candidate, dir, ctx) {
			const found = items.get(candidate.id);
			if (!found) throw new Error(`${candidate.id} was not offered`);
			mkdirSync(dir, { recursive: true });
			const out = safeJoin(
				dir,
				`${createHash("sha1").update(candidate.id).digest("hex").slice(0, 16)}.${safeExt(found.item.file_type, "mp3")}`,
			);
			const got = await found.provider.search.fetch(found.item, out, ctx);
			return {
				file: got.path,
				record: got.record as unknown as { [key: string]: unknown },
			};
		},
	};
}

// ---- 4. AI generation (local, free) ------------------------------------------------------------------------------------

export interface AiOptions {
	/** Why generation cannot run here (not installed), or null when it can. */
	readonly unavailable: string | null;
	/** Write one generated sound to `out`; the daemon wires the local `stable-audio-3` provider. */
	generate(prompt: string, out: string, ctx: RunContext): Promise<void>;
	readonly dir: string;
	/** The model's name for the license field. */
	readonly label: string;
}

export function aiPrompt(type: string): string {
	const words: Record<string, string> = {
		pop: "a short bubble pop sound effect, dry, no music",
		ding: "a short bright ding notification chime, no music",
		click: "a single crisp mouse click sound effect, no music",
		whoosh: "a quick whoosh swoosh transition sound effect, no music",
		impact: "a heavy cinematic impact hit sound effect, no music",
		hit: "a punchy hit sound effect, no music",
		typing: "keyboard typing sound effect, no music",
	};
	return words[type] ?? `a short ${type} sound effect, no music`;
}

/** Where the sound generated for a type goes: the type comes from a reference's analysis, so it is reduced first. */
export function aiFile(dir: string, type: string): string {
	return safeJoin(dir, `generated_${safeName(type)}.wav`);
}

export function aiSource(opts: AiOptions): SfxSource {
	return {
		id: "ai",
		async offer(events, ctx): Promise<SourceOffer> {
			if (opts.unavailable)
				return { status: "skipped", reason: opts.unavailable, candidates: [] };
			mkdirSync(opts.dir, { recursive: true });
			const out: SoundCandidate[] = [];
			const problems: string[] = [];
			for (const type of [
				...new Set(events.map((e: SfxMatchEvent) => e.type)),
			]) {
				const prompt = aiPrompt(type);
				const file = aiFile(opts.dir, type);
				try {
					await opts.generate(prompt, file, ctx);
					out.push({
						id: `ai:${type}`,
						source: "ai",
						label: `${opts.label}: ${prompt}`,
						file,
						license: `generated locally with ${opts.label} (no third-party license)`,
						resource: {
							kind: "generated",
							model: opts.label,
							prompt,
							path: file,
						},
						for_types: [type],
					});
				} catch (error) {
					if (ctx.signal?.aborted) throw error;
					problems.push(`${type}: ${(error as Error).message}`);
				}
			}
			return {
				status: out.length > 0 ? "ok" : "failed",
				...(problems.length > 0 ? { reason: problems.join("; ") } : {}),
				candidates: out,
			};
		},
	};
}
