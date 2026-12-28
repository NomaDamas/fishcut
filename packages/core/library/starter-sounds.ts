// 기본 소리 묶음 (glossary, #1225): the CC0 sounds a new machine may take once into its 내 라이브러리, pinned in
// packages/core/library/audio/starter.json by source, id and sha256. No sound file is in the repository or the app:
// the daemon's job `library.install_starter` (apps/server/src/starter-sounds.ts) fetches each pin from its source and
// keeps it only when the bytes hash to the pin. Every pin is a CC0 Openverse item that does not come from Freesound.
// Browser safe (data only, no Node imports). Editing the list is removing a line; a new pin needs its sha256.
import data from "./audio/starter.json" with { type: "json" };

/** The two sounds a frame is made with (the keys of its `audio`), and the kind of sound each is. */
const ROLE_KINDS = { bgm: "bgm", card_sfx: "sfx" } as const;
export type FrameSoundRole = keyof typeof ROLE_KINDS;
export const FRAME_SOUND_ROLES = Object.keys(
	ROLE_KINDS,
) as readonly FrameSoundRole[];

export interface StarterSound {
	/** The library id it is listed under (`starter_<kind>_<name>`). */
	readonly id: string;
	readonly kind: "sfx" | "bgm";
	/**
	 * 기본 소리 (glossary, #2812): the frame sound this one is when the machine does not have the one the frame names.
	 * One sound for each role; to choose another, move the mark to its line.
	 */
	readonly default_for?: FrameSoundRole;
	/** What it is for (`whoosh`, `ding`, `upbeat`, ...), as the shared index's `use_for`. */
	readonly use_for: readonly string[];
	/** The 소리 검색 source (provider id) the pin is fetched from. */
	readonly source: string;
	/** The source's own id for the item. */
	readonly source_id: string;
	/** Openverse: the site the item lives on; never `freesound`. */
	readonly via: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly duration_ms: number;
	readonly license_id: "CC0-1.0";
	readonly license_url: string;
	readonly title: string;
	readonly author: string;
	/** The item's page at its source. */
	readonly source_url: string;
}

const ID = /^starter_(?:sfx|bgm)_[a-z0-9_]{1,40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Why a pinned list entry cannot be used, or undefined when it can. */
export function starterSoundProblem(value: unknown): string | undefined {
	if (typeof value !== "object" || value === null) return "not an object";
	const s = value as { [key: string]: unknown };
	const text = (k: string) => typeof s[k] === "string" && s[k] !== "";
	if (typeof s.id !== "string" || !ID.test(s.id))
		return "id is starter_<sfx|bgm>_<name>";
	if (s.kind !== "sfx" && s.kind !== "bgm") return "kind is sfx or bgm";
	if (!s.id.startsWith(`starter_${s.kind}_`)) return "id names its kind";
	if (
		s.default_for !== undefined &&
		!FRAME_SOUND_ROLES.some(
			(role) => role === s.default_for && ROLE_KINDS[role] === s.kind,
		)
	)
		return "default_for is bgm for a bgm sound, card_sfx for an sfx sound";
	if (s.source !== "openverse") return "source is openverse";
	if (typeof s.source_id !== "string" || !UUID.test(s.source_id))
		return "source_id is an Openverse id";
	if (!text("via") || s.via === "freesound")
		return "via is a site other than Freesound";
	if (typeof s.sha256 !== "string" || !SHA256.test(s.sha256))
		return "sha256 is 64 lowercase hex characters";
	for (const k of ["bytes", "duration_ms"])
		if (!Number.isInteger(s[k]) || (s[k] as number) <= 0)
			return `${k} is a positive integer`;
	if (s.license_id !== "CC0-1.0") return "license_id is CC0-1.0";
	for (const k of ["license_url", "source_url"])
		if (typeof s[k] !== "string" || !(s[k] as string).startsWith("https://"))
			return `${k} is an https address`;
	for (const k of ["title", "author"]) if (!text(k)) return `${k} is missing`;
	if (
		!Array.isArray(s.use_for) ||
		!s.use_for.every((u) => typeof u === "string")
	)
		return "use_for is a list of words";
	return undefined;
}

/**
 * A pinned list (the repository's, or a test's), every entry checked; throws on the first bad one, a repeated id or two
 * sounds that are the default for one role.
 */
export function readStarterSounds(raw: unknown): StarterSound[] {
	const sounds = (raw as { sounds?: unknown })?.sounds;
	if (!Array.isArray(sounds)) throw new Error("starter list: no sounds");
	const seen = new Set<string>();
	for (const [i, s] of sounds.entries()) {
		const problem = starterSoundProblem(s);
		if (problem) throw new Error(`starter list sounds[${i}]: ${problem}`);
		const id = (s as StarterSound).id;
		if (seen.has(id)) throw new Error(`starter list: ${id} twice`);
		seen.add(id);
	}
	const list = sounds as StarterSound[];
	for (const role of FRAME_SOUND_ROLES)
		if (list.filter((s) => s.default_for === role).length > 1)
			throw new Error(`starter list: default_for ${role} twice`);
	return list;
}

export const STARTER_SOUNDS: readonly StarterSound[] = readStarterSounds(data);
