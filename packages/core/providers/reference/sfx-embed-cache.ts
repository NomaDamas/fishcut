// The 소리 묘사 cache of 효과음 맞춤: a second run on the same reference describes nothing again. One JSON file per
// described thing, in `<dataDir>/cache/sfx-embedding/<model dir>/`:
//   clip   key = sha256 of the file's bytes + the stretch (start_s, end_s) + the model key (id, repo, revision)
//   text   key = sha256 of the sentence + the model key
// A different model, revision or file content is a different key, so an old answer is never reused for new input.
// Only successful descriptions are kept (a clip that could not be read is asked again). The folder is capped by
// entries and bytes; past either cap the least recently used files (by modified time, touched on every hit) go first.
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type {
	ClipDescription,
	ClipRequest,
	Description,
	SfxEmbedder,
} from "../audio/embedding.ts";
import type { RunContext } from "../provider.ts";
import { safeName } from "./safe-name.ts";

export const EMBED_CACHE_RULES = {
	/** Most files kept across all models. */
	max_entries: 20_000,
	/** Most bytes kept (an entry is a few kB: 512 numbers plus six features). */
	max_bytes: 128 * 1024 * 1024,
} as const;

export interface EmbedCacheOptions {
	/** `<dataDir>/cache/sfx-embedding`. */
	readonly dir: string;
	/** `embeddingModelKey(model)`: id, repo and revision. */
	readonly modelKey: string;
	/** The model name the report carries when every answer came from the cache. */
	readonly modelLabel: string;
	readonly rules?: { max_entries: number; max_bytes: number };
}

const sha = (data: string | Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

interface ClipEntry {
	embedding: readonly number[];
	features: NonNullable<ClipDescription["features"]>;
	total_s: number | null;
}

/** Evict the oldest files until the folder is within its caps. */
export function pruneEmbedCache(
	dir: string,
	rules: { max_entries: number; max_bytes: number } = EMBED_CACHE_RULES,
): number {
	if (!existsSync(dir)) return 0;
	const files: { path: string; mtime: number; size: number }[] = [];
	for (const sub of readdirSync(dir, { withFileTypes: true })) {
		if (!sub.isDirectory()) continue;
		for (const f of readdirSync(join(dir, sub.name))) {
			if (!f.endsWith(".json")) continue;
			const path = join(dir, sub.name, f);
			try {
				const st = statSync(path);
				files.push({ path, mtime: st.mtimeMs, size: st.size });
			} catch {
				// gone already
			}
		}
	}
	let bytes = files.reduce((n, f) => n + f.size, 0);
	let count = files.length;
	let removed = 0;
	files.sort((a, b) => a.mtime - b.mtime);
	for (const f of files) {
		if (count <= rules.max_entries && bytes <= rules.max_bytes) break;
		rmSync(f.path, { force: true });
		count--;
		bytes -= f.size;
		removed++;
	}
	return removed;
}

/** An embedder that answers from the cache and asks `inner` only for what it has not described before. */
export function cachedEmbedder(
	inner: SfxEmbedder,
	opts: EmbedCacheOptions,
): SfxEmbedder & { readonly stats: { hits: number; misses: number } } {
	const dir = join(opts.dir, safeName(opts.modelKey, 48));
	const stats = { hits: 0, misses: 0 };
	const read = <T>(key: string): T | undefined => {
		const file = join(dir, `${key}.json`);
		try {
			const value = JSON.parse(readFileSync(file, "utf8")) as T;
			const now = new Date();
			utimesSync(file, now, now);
			return value;
		} catch {
			return undefined;
		}
	};
	const write = (key: string, value: unknown) => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `${key}.json`);
		const tmp = `${file}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify(value));
		renameSync(tmp, file);
	};
	const clipKey = (c: ClipRequest): string | null => {
		try {
			const bytes = readFileSync(c.path);
			return sha(
				`clip\0${opts.modelKey}\0${sha(bytes)}\0${c.start_s ?? 0}\0${c.end_s ?? ""}`,
			);
		} catch {
			return null; // unreadable file: let the model report the error
		}
	};
	return {
		stats,
		async embed(clips, texts, ctx: RunContext): Promise<Description> {
			const keys = clips.map(clipKey);
			const got = new Map<string, ClipDescription>();
			const missClips: ClipRequest[] = [];
			clips.forEach((c, i) => {
				const key = keys[i];
				const hit = key ? read<ClipEntry>(key) : undefined;
				if (hit?.embedding && hit.features) {
					got.set(c.id, {
						id: c.id,
						embedding: hit.embedding,
						features: hit.features,
						total_s: hit.total_s,
						error: null,
					});
					stats.hits++;
				} else {
					missClips.push(c);
					stats.misses++;
				}
			});
			const textKey = (t: string) => sha(`text\0${opts.modelKey}\0${sha(t)}`);
			const texts_ = new Map<string, readonly number[]>();
			const missTexts: string[] = [];
			for (const t of texts) {
				const hit = read<{ embedding: number[] }>(textKey(t));
				if (hit?.embedding) {
					texts_.set(t, hit.embedding);
					stats.hits++;
				} else {
					missTexts.push(t);
					stats.misses++;
				}
			}
			let model = opts.modelLabel;
			if (missClips.length > 0 || missTexts.length > 0) {
				const fresh = await inner.embed(missClips, missTexts, ctx);
				model = fresh.model;
				for (const d of fresh.clips) {
					got.set(d.id, d);
					const at = clips.findIndex((c) => c.id === d.id);
					const key = at >= 0 ? keys[at] : null;
					if (key && d.error === null && d.embedding && d.features)
						write(key, {
							embedding: d.embedding,
							features: d.features,
							total_s: d.total_s,
						});
				}
				for (const [t, embedding] of fresh.texts) {
					texts_.set(t, embedding);
					write(textKey(t), { embedding });
				}
				pruneEmbedCache(opts.dir, opts.rules);
			}
			return {
				model,
				clips: clips
					.map((c) => got.get(c.id))
					.filter((d): d is ClipDescription => d !== undefined),
				texts: texts_,
			};
		},
	};
}
