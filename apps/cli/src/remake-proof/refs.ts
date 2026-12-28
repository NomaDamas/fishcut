import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256FileSync } from "@fishcut/core/file-hash";

// The reference fixtures of goal reference-remake: a committed manifest (ids, sha256) and git-ignored media. The media
// root is `FISHCUT_REMAKE_REFS_DIR`, default `<repo>/research/2026-11-18-reference-remake/references`. A file whose
// sha256 differs from the manifest, or that is missing, is a FAIL with the path and both digests, never a silent skip.

export const MANIFEST = "scripts/remake-proof/fixtures/references.json";
export const DEFAULT_REFS_DIR =
	"research/2026-11-18-reference-remake/references";

export interface ManifestRef {
	readonly id: string;
	readonly file: string;
	readonly sha256: string;
	readonly duration_s: number;
	readonly width: number;
	readonly height: number;
	readonly fps: number;
}

export function readManifest(root: string): readonly ManifestRef[] {
	const parsed = JSON.parse(readFileSync(join(root, MANIFEST), "utf8")) as {
		references?: ManifestRef[];
	};
	if (!parsed.references?.length)
		throw new Error(`${MANIFEST} lists no reference`);
	return parsed.references;
}

export function mediaRoot(
	root: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): string {
	return resolve(root, env.FISHCUT_REMAKE_REFS_DIR || DEFAULT_REFS_DIR);
}

export type RefMedia =
	| { readonly ok: true; readonly path: string; readonly sha256: string }
	| { readonly ok: false; readonly problem: string };

export { sha256FileSync as sha256File };

/** The reference's media file with its sha256 checked against the manifest. */
export function verifyRef(ref: ManifestRef, refsDir: string): RefMedia {
	const path = join(refsDir, ref.file);
	if (!existsSync(path))
		return {
			ok: false,
			problem: `${ref.id} media missing: ${path} (set FISHCUT_REMAKE_REFS_DIR to the folder that holds ${ref.file})`,
		};
	const got = sha256FileSync(path);
	if (got !== ref.sha256)
		return {
			ok: false,
			problem: `${ref.id} sha256 differs from the manifest: ${path} is ${got}, manifest ${ref.sha256}`,
		};
	return { ok: true, path, sha256: got };
}

export const PINS = "scripts/remake-proof/fixtures/bgm-pins.json";
export const PIN_DIR = "bgm";

/** A pinned original song: its sha256, title and how the bytes were fetched (#1469), not from where (#2611). */
export interface BgmPin {
	readonly sha256: string;
	readonly ext: string;
	readonly source_title?: string;
	readonly fetched_at?: string;
	readonly fetched_with?: string;
}

/** The pins by reference id; an older plain sha256 string counts as a pin with no source. */
export function readPins(root: string): Record<string, BgmPin> {
	const file = join(root, PINS);
	if (!existsSync(file)) return {};
	const raw = JSON.parse(readFileSync(file, "utf8")) as Record<
		string,
		string | BgmPin | null
	>;
	const out: Record<string, BgmPin> = {};
	for (const [id, v] of Object.entries(raw)) {
		if (typeof v === "string" && /^[0-9a-f]{64}$/.test(v))
			out[id] = { sha256: v, ext: "mp3" };
		else if (v && typeof v === "object") out[id] = v;
	}
	return out;
}

/** The pinned original's file `<refsDir>/bgm/<sha256>.<ext>`, its bytes checked against the pin. */
export function verifyPin(
	pin: BgmPin,
	refsDir: string,
): { ok: true; path: string } | { ok: false; problem: string } {
	const path = join(refsDir, PIN_DIR, `${pin.sha256}.${pin.ext}`);
	if (!existsSync(path))
		return {
			ok: false,
			problem: `pinned original missing: ${path} (the file the pin ${pin.sha256} names)`,
		};
	const got = sha256FileSync(path);
	return got === pin.sha256
		? { ok: true, path }
		: {
				ok: false,
				problem: `pinned original ${path} is ${got}, the pin says ${pin.sha256}`,
			};
}
