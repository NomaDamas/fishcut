// Where a CapCut resource path points on this Mac (goal capcut-render, AC-3): the one cache-presence rule the
// classifier (resources.ts) and the import (a CapCut animation is drawn only from a bundle in this Mac's cache,
// animation.ts) both ask. Its own module so that animation.ts does not import the classifier (an import cycle with
// unmapped.ts, which the classifier asks for the compound verdict). Pure: the caller passes `exists`.

/** Where a path or address points. `in-draft` is CapCut's `##_draftpath_placeholder_<id>_##` prefix. */
export type PathLocation =
	| "none"
	| "in-draft"
	| "url"
	| "app-bundle"
	| "cache"
	| "fonts"
	| "user";

/** This Mac's CapCut folders and a file test (the classifier's options have more). */
export interface CacheCheck {
	/**
	 * Directories that hold this Mac's CapCut files: the `User Data` folder, the app's `Contents` folder, the
	 * `Library/Fonts` folder of the app container. A draft path under `/User Data/`, `.app/Contents/` or
	 * `/Library/Fonts/` is looked up under the matching root too, so a draft written on another Mac still resolves.
	 */
	readonly cacheRoots: readonly string[];
	exists(path: string): boolean;
}

// ---- paths ----------------------------------------------------------------------------------------------

const PLACEHOLDER = /^##_draftpath_placeholder_[0-9A-Fa-f-]{36}_##/;

export function normalize(path: string): string {
	const out: string[] = [];
	for (const part of path.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") out.pop();
		else out.push(part);
	}
	return (path.startsWith("/") ? "/" : "") + out.join("/");
}

export interface Located {
	location: PathLocation;
	present: boolean | null;
}

export function locate(raw: string, opts: CacheCheck): Located {
	if (raw === "") return { location: "none", present: null };
	if (PLACEHOLDER.test(raw)) return { location: "in-draft", present: null };
	if (/^https?:\/\//.test(raw)) return { location: "url", present: null };
	const path = normalize(raw);
	let location: PathLocation = "user";
	let marker = "";
	if (path.includes(".app/Contents/")) {
		location = "app-bundle";
		marker = ".app/Contents/";
	} else if (path.includes("/Library/Fonts/")) {
		location = "fonts";
		marker = "/Library/Fonts/";
	} else if (path.includes("/User Data/")) {
		location = "cache";
		marker = "/User Data/";
	} else if (opts.cacheRoots.some((r) => path.startsWith(`${normalize(r)}/`))) {
		location = "cache";
	}
	if (location === "user") return { location, present: opts.exists(path) };
	const candidates = [path];
	if (marker) {
		const rest = path.slice(path.indexOf(marker) + marker.length);
		for (const root of opts.cacheRoots) {
			const r = normalize(root);
			const last = r.slice(r.lastIndexOf("/") + 1);
			const wanted =
				marker === "/User Data/"
					? "User Data"
					: marker === ".app/Contents/"
						? "Contents"
						: "Fonts";
			if (last === wanted) candidates.push(`${r}/${rest}`);
		}
	}
	return { location, present: candidates.some((c) => opts.exists(c)) };
}

/** A draft path field may hold several paths joined by `;` (LUT list). */
function pathList(raw: string): string[] {
	return raw.split(";").filter((p) => p !== "");
}

/** Where a CapCut resource path (one or several joined by `;`) points on this Mac. */
export type CachePlace =
	| { readonly kind: "none" }
	| { readonly kind: "user"; readonly present: boolean }
	| { readonly kind: "in-draft" }
	| { readonly kind: "missing"; readonly location: PathLocation }
	| { readonly kind: "cache"; readonly location: PathLocation };

/**
 * The one cache-presence rule: the classifier (`local-cache` or `not-supported`) and the import (a CapCut animation
 * is drawn only from a bundle in this Mac's cache, animation.ts) both ask this.
 */
export function cachePlace(raw: string, opts: CacheCheck): CachePlace {
	const paths = pathList(raw);
	if (paths.length === 0) return { kind: "none" };
	const found = paths.map((p) => locate(p, opts));
	const first = found[0] as Located;
	const missing = found.filter((f) => f.present === false).length;
	if (found.every((f) => f.location === "user"))
		return { kind: "user", present: missing === 0 };
	if (found.some((f) => f.location === "in-draft")) return { kind: "in-draft" };
	// a server address is not a file of this Mac's cache: nothing says it is there (`present` is null), so it is missing
	if (found.some((f) => f.location === "url"))
		return { kind: "missing", location: "url" };
	if (missing > 0) return { kind: "missing", location: first.location };
	return { kind: "cache", location: first.location };
}

/**
 * `provenance.provider` of an asset whose file import opened from this Mac's CapCut folders (#1484): music, a
 * still sticker image, a video or photo of CapCut's cache. Its `recipe_hash` is the file's sha256. Fishcut reads
 * the file where it is (the project holds a link), the project bundle leaves it out (`bundle-rules.json`
 * `capcut-cache`), and the draft write leaves the mark out of `fishcut.json` (import makes it again).
 */
export const CAPCUT_CACHE_PROVIDER = "capcut.cache";

/**
 * Is this media path one import opens from this Mac's CapCut folders? The path as written is under one of
 * `cacheRoots` and the file is there. Import opens the path as written, so a path under another user's folder is not.
 * The `/User Data/`, `.app/Contents/` and `/Library/Fonts/` markers `locate` uses to find another Mac's path under
 * this Mac's roots do not count here: a draft is untrusted, and a file of its own at such a path is the person's
 * media, not CapCut's. The import marks the asset from this one rule; `capcut import` also asks that the file's real
 * path is under a root before it links instead of copying.
 */
export function inCapcutCache(raw: string, opts: CacheCheck): boolean {
	if (raw === "" || raw.includes(";")) return false;
	const path = normalize(raw);
	return (
		path.startsWith("/") &&
		opts.cacheRoots.some((r) => {
			const root = normalize(r);
			return root.length > 1 && path.startsWith(`${root}/`);
		}) &&
		opts.exists(path)
	);
}
