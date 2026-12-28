// The 오디오 tool's library list rules (#1144), pure so the unit test reads the same rules as the screen: which rows
// a category shows for a search, and the starred ids kept on this device.
import type { LibraryListing } from "@/shared/api";

/** The library categories of the 오디오 tool (ids of the page's CATEGORIES table). */
export type LibraryCategory = "music" | "sfx" | "favorites";

export const LIBRARY_CATEGORY_LABELS: { [c in LibraryCategory]: string } = {
	favorites: "즐겨찾기",
	music: "음악",
	sfx: "효과음",
};

/** localStorage key of the starred library ids (a JSON array; a view setting, glossary 즐겨찾기). */
export const FAVORITES_KEY = "fishcut.library-favorites";

/** The starred ids from the stored setting (anything unreadable is no stars). */
export function parseFavorites(stored: string | null): string[] {
	try {
		const v = JSON.parse(stored ?? "[]");
		return Array.isArray(v)
			? v.filter((x): x is string => typeof x === "string")
			: [];
	} catch {
		return [];
	}
}

/** The rows of `category` that match `query` (name, artist, id, use_for; case-insensitive), in index order. */
export function libraryRows(
	sounds: readonly LibraryListing[],
	category: LibraryCategory,
	favorites: readonly string[],
	query: string,
): LibraryListing[] {
	const q = query.trim().toLowerCase();
	const kind = category === "music" ? "bgm" : "sfx";
	return sounds
		.filter((s) => {
			if (
				category === "favorites" ? !favorites.includes(s.id) : s.kind !== kind
			)
				return false;
			if (!q) return true;
			return [s.name, s.artist, s.id, ...s.use_for].some((t) =>
				t.toLowerCase().includes(q),
			);
		})
		.sort((a, b) => Number(b.available) - Number(a.available));
}
