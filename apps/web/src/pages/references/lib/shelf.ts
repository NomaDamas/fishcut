// The buttons over 보관함 and how many each would show.
import {
	SHELF_PLATFORMS,
	SHELF_STATES,
	type ShelfEntry,
	type ShelfPlatform,
	type ShelfState,
	shelfStateOf,
} from "@fishcut/core/discovery/shelf";

export const SHELF_STATE_NAMES: Record<ShelfState, string> = {
	unused: "아직 안 씀",
	unposted: "아직 안 올림",
	posted: "올림",
};

/** One maker: the same name on another service is another. A link of no service has none. */
export interface Maker {
	name: string;
	platform: ShelfPlatform | null;
}

const account = (name: string) =>
	name.trim().replace(/^@/, "").normalize("NFC").toLowerCase();

/**
 * The title line of a 보관함 card, or null for none. A reel with no title of its own is downloaded as
 * "Video by <account>", which only says again what the line above says.
 */
export function shelfTitle({
	title,
	creator,
}: Pick<ShelfEntry, "title" | "creator">): string | null {
	const named = /^Video by (.+)$/.exec(title?.trim() ?? "")?.[1];
	return named && creator && account(named) === account(creator) ? null : title;
}

/** The entries the service and creator choices leave: the state buttons count these. A creator is of one service. */
export const narrowedShelf = (
	entries: readonly ShelfEntry[],
	platform: ShelfPlatform | undefined,
	creator: Maker | undefined,
): ShelfEntry[] =>
	entries.filter((entry) =>
		creator
			? entry.creator === creator.name && entry.platform === creator.platform
			: platform === undefined || entry.platform === platform,
	);

export const stateCounts = (entries: readonly ShelfEntry[]) =>
	SHELF_STATES.map((state) => ({
		state,
		count: entries.filter((entry) => shelfStateOf(entry) === state).length,
	}));

/** The services that have a kept reference, in core's order. */
export const shelfServices = (entries: readonly ShelfEntry[]) =>
	SHELF_PLATFORMS.map((id) => ({
		id,
		count: entries.filter((entry) => entry.platform === id).length,
	})).filter((service) => service.count > 0);
