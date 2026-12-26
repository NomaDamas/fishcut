// The sounds a CapCut draft uses and where each one came from (glossary 소리 기록, 초안 연결, #1533). Pure: it reads the
// draft's timeline as parsed JSON and the project document, and asks the caller for the two things only the disk can
// tell (the sha256 of a file, the local sound kit's entry for a sha256). The CLI sends the result in `draft.link`
// (packages/core/commands/draft-link.ts).
// A sound is found by sha256, never by path: the same bytes sit in a project folder, in a draft's Resources and in
// the kit, and a copy keeps its facts.
import {
	type DraftSound,
	REFERENCE_KIND,
	sourceRecordOf,
	type VideoDocument,
} from "../document/index.ts";
import { licenseInfoOf } from "../kernel/index.ts";
import { isObj } from "./obj.ts";

/** One audio entry of a draft (`materials.audios`) that a segment of the draft plays. */
export interface DraftAudio {
	/** The entry's id: the record's `key`. */
	readonly key: string;
	readonly name: string;
	/** CapCut's entry type: `sound` (효과음), `music`, `extract_music` (the sound of a video), `recording`, ... */
	readonly type: string;
	/** The file, absolute (a draft-relative placeholder path is already resolved against the draft folder). */
	readonly path: string;
}

const PLACEHOLDER = /^##_draftpath_placeholder_[^#]*_##\/?/;

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * The audio entries of a draft's timeline that a segment plays, in track order, once each. An entry no segment plays
 * (a leftover of an edit) is not a sound of the video. `root` is the draft folder, for the placeholder path form.
 */
export function draftAudiosOf(timeline: unknown, root: string): DraftAudio[] {
	if (!isObj(timeline)) return [];
	const materials = isObj(timeline.materials) ? timeline.materials : {};
	const audios = Array.isArray(materials.audios) ? materials.audios : [];
	const entries = new Map<string, DraftAudio>();
	for (const a of audios) {
		if (!isObj(a) || typeof a.id !== "string" || a.id === "") continue;
		const raw = text(a.path);
		if (raw === "") continue;
		const path = PLACEHOLDER.test(raw)
			? `${root.replace(/\/+$/, "")}/${raw.replace(PLACEHOLDER, "")}`
			: raw;
		entries.set(a.id, {
			key: a.id,
			name: text(a.name),
			type: text(a.type),
			path,
		});
	}
	const played: DraftAudio[] = [];
	const seen = new Set<string>();
	for (const t of Array.isArray(timeline.tracks) ? timeline.tracks : []) {
		if (!isObj(t) || !Array.isArray(t.segments)) continue;
		for (const s of t.segments) {
			if (!isObj(s) || typeof s.material_id !== "string") continue;
			const e = entries.get(s.material_id);
			if (!e || seen.has(e.key)) continue;
			seen.add(e.key);
			played.push(e);
		}
	}
	return played;
}

/** What the local sound kit's manifest says about one sound (`~/.fishcut/library/sfx-local/manifest.jsonl`). */
export interface KitEntry {
	readonly id: string;
	readonly name?: string;
	readonly source?: string;
	readonly license?: string;
	readonly license_url?: string;
}

/**
 * Where the local sound kit's manifest is on this computer, or undefined when the person turned it off (an empty
 * `FISHCUT_LOCAL_SOUNDS`). The names and the default are the ones of `scripts/tools/local-sounds.json`, which the
 * Python reader (`local_sounds.py`) uses; `draft-sounds.test.ts` holds the two to the same values, because product
 * code does not point at `scripts/`.
 */
export function kitManifestPath(
	env: { readonly [name: string]: string | undefined },
	home: string,
): string | undefined {
	const own = env.FISHCUT_LOCAL_SOUNDS;
	if (own !== undefined) return own === "" ? undefined : expandHome(own, home);
	const root = env.FISHCUT_HOME
		? expandHome(env.FISHCUT_HOME, home)
		: `${home.replace(/\/+$/, "")}/.fishcut`;
	return `${root.replace(/\/+$/, "")}/library/sfx-local/manifest.jsonl`;
}

function expandHome(p: string, home: string): string {
	return p === "~" || p.startsWith("~/") ? `${home}${p.slice(1)}` : p;
}

/**
 * The kit entries of a manifest by sha256: the file's own hash and `source_sha256` (the untouched original of a file
 * the person trimmed), so the draft can name either. A line that is not JSON or lacks `id` is skipped.
 */
export function parseKitManifest(textOfFile: string): Map<string, KitEntry> {
	const bySha = new Map<string, KitEntry>();
	for (const line of textOfFile.split("\n")) {
		if (line.trim() === "") continue;
		let row: unknown;
		try {
			row = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isObj(row) || typeof row.id !== "string") continue;
		const entry: KitEntry = {
			id: row.id,
			...defined({
				name: text(row.name) || undefined,
				source: text(row.source) || undefined,
				license: text(row.license) || undefined,
				license_url: text(row.license_url) || undefined,
			}),
		};
		for (const k of ["sha256", "source_sha256"])
			if (typeof row[k] === "string" && /^[0-9a-f]{64}$/.test(row[k]))
				bySha.set(row[k] as string, entry);
	}
	return bySha;
}

export interface SoundLookups {
	/** sha256 of the file, or undefined when it cannot be read. */
	hash(path: string): string | undefined;
	/** The local sound kit's entry whose file (or untouched original) has this sha256. */
	kit(sha256: string): KitEntry | undefined;
}

const defined = <T extends { readonly [k: string]: string | undefined }>(
	o: T,
): { [K in keyof T]?: string } =>
	Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
		[K in keyof T]?: string;
	};

/**
 * The record of one sound. Order of what it is told as: the sound of a reference video of the project, a file of
 * 소리 검색 (the project's asset has a 출처 기록), an entry of the local sound kit, and otherwise a file of the
 * person's. Only the first match counts, so a kit sound that was also put into the project as a fetched file keeps
 * the richer 출처 기록.
 */
export function soundRecordOf(
	audio: DraftAudio,
	doc: VideoDocument,
	lookups: SoundLookups,
	now: string,
): DraftSound {
	const sha256 = lookups.hash(audio.path);
	const base = {
		key: audio.key,
		name: audio.name,
		path: audio.path,
		...(sha256 === undefined ? {} : { sha256 }),
	};
	if (sha256 === undefined)
		return { ...base, origin: "file", recorded_at: now };
	const same = doc.assets.filter((a) => a.source?.sha256 === sha256);
	const reference = same.find((a) => a.kind === REFERENCE_KIND);
	if (reference)
		return {
			...base,
			origin: "reference",
			reference_id: reference.id,
			recorded_at: now,
		};
	for (const a of same) {
		const r = sourceRecordOf(a);
		if (!r) continue;
		return {
			...base,
			origin: "fetched",
			source: {
				...defined({
					id: r.source_id,
					title: r.title,
					url: r.source_url,
					author: r.author,
					license: licenseInfoOf(r.license_id)?.label ?? r.license_id,
					license_url: r.license_url,
					license_id: r.license_id,
				}),
			},
			recorded_at: now,
		};
	}
	const kit = lookups.kit(sha256);
	if (kit)
		return {
			...base,
			origin: "library",
			source: {
				...defined({
					id: kit.id,
					title: kit.name,
					url: kit.source,
					license: kit.license,
					license_url: kit.license_url,
				}),
			},
			recorded_at: now,
		};
	return { ...base, origin: "file", recorded_at: now };
}

/** The records of every sound the draft plays. */
export function soundRecordsOf(
	audios: readonly DraftAudio[],
	doc: VideoDocument,
	lookups: SoundLookups,
	now: string,
): DraftSound[] {
	return audios.map((a) => soundRecordOf(a, doc, lookups, now));
}
