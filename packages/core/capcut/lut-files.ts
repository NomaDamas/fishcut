// Finds the file of a colour lookup (필터, LUT) in the user's local CapCut files (goal capcut-render row 29). The
// document holds only a path relative to CapCut's "User Data" folder (`lut`, look.ts); this resolves it at draw time on
// this Mac and nowhere else. Nothing here copies or stores a CapCut file. Node only (the daemon and the CLI).
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

/**
 * Where this Mac's CapCut keeps cache files, the app bundle and fonts. `FISHCUT_CAPCUT_CACHE_ROOTS` (':' list)
 * overrides. The sandboxed app writes its own paths through its container (`Containers/<app id>/Data/Movies` links to
 * `~/Movies`), so that spelling of the `User Data` folder is a root too: a rule that asks "is the path as written under
 * a root" (cache-place.ts `inCapcutCache`, #1484) needs both spellings.
 */
export function defaultCacheRoots(): string[] {
	const fromEnv = (process.env.FISHCUT_CAPCUT_CACHE_ROOTS ?? "")
		.split(":")
		.filter((r) => r !== "");
	if (fromEnv.length > 0) return fromEnv;
	const home = homedir();
	return [
		join(home, "Movies/CapCut/User Data"),
		join(
			home,
			"Library/Containers/com.lemon.lvoverseas/Data/Movies/CapCut/User Data",
		),
		"/Applications/CapCut.app/Contents",
		join(home, "Library/Containers/com.lemon.lvoverseas/Data/Library/Fonts"),
	];
}

/**
 * Files a CapCut filter folder may hold its table in, first match wins: a lookup picture (`filter/filter.png`), a
 * packed 3D table (`AmazingFeature/texture/filter.cube.vf`), the look picture of a Lumi filter graph
 * (`AmazingFeature/resource/images/lut*.png`), and the Lumi filter pass's own picture.
 */
const BUNDLE_FILES = [
	"filter/filter.png",
	"AmazingFeature/texture/filter.cube.vf",
	"AmazingFeature/resource/images/lut*.png",
	"AmazingFeature/effects/LumiLvFilter/image/filter.png",
];

const EXT = /\.(cube|png|vf)$/i;

/**
 * The only folders of a CapCut root a lookup may live in: the effect cache (filters) and the installed LUT folder.
 * Everything else under "User Data" (the user's drafts with their thumbnails and pictures, `Projects/`) is never read.
 */
export const LUT_FOLDERS = ["Cache/effect", "Resources/Lut"] as const;

const allowed = (rel: string): boolean =>
	LUT_FOLDERS.some((d) => rel === d || rel.startsWith(`${d}/`));

/** The real path of `file` relative to the real `root`, when it lies inside one of the lookup folders. */
function insideLutFolders(root: string, file: string): boolean {
	try {
		const r = realpathSync(root);
		const f = realpathSync(file);
		const prefix = r.endsWith(sep) ? r : r + sep;
		if (!f.startsWith(prefix)) return false;
		return allowed(f.slice(prefix.length).split(sep).join("/"));
	} catch {
		return false;
	}
}

function fromBundle(dir: string): string | undefined {
	for (const pattern of BUNDLE_FILES) {
		const star = pattern.indexOf("*");
		if (star < 0) {
			const f = join(dir, pattern);
			if (existsSync(f) && statSync(f).isFile()) return f;
			continue;
		}
		const parent = join(dir, pattern.slice(0, pattern.lastIndexOf("/")));
		const [pre, post] = pattern.slice(pattern.lastIndexOf("/") + 1).split("*");
		if (!existsSync(parent)) continue;
		const hit = readdirSync(parent)
			.sort()
			.find((n) => n.startsWith(pre ?? "") && n.endsWith(post ?? ""));
		if (hit) return join(parent, hit);
	}
	return undefined;
}

/**
 * The absolute file for a lookup path, or undefined when it is not on this Mac, is outside the lookup folders
 * (LUT_FOLDERS), climbs out of the root, or is no table (a .cube, a .png or a .vf, or a folder that holds one).
 */
export function resolveLutFile(
	rel: string,
	roots: readonly string[] = defaultCacheRoots(),
): string | undefined {
	if (
		rel === "" ||
		rel.startsWith("/") ||
		rel.split("/").includes("..") ||
		!allowed(rel.replace(/\/+$/, ""))
	)
		return undefined;
	for (const root of roots) {
		const target = join(root, rel);
		if (!existsSync(target) || !insideLutFolders(root, target)) continue;
		const file = statSync(target).isDirectory() ? fromBundle(target) : target;
		if (file && EXT.test(file) && insideLutFolders(root, file)) return file;
	}
	return undefined;
}
