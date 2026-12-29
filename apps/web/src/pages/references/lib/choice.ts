// What 둘러보기 is narrowed to (#2660): a group, a kept word, or one creator, whose followed account may be named.
import type { BrowseSort } from "@fishcut/core/discovery/browse";
import type { DatasetPlatform } from "@fishcut/core/discovery/dataset";
import type { FollowedAccountView } from "@fishcut/core/discovery/follow";
import type { ShelfPlatform } from "@fishcut/core/discovery/shelf";
import type { BrowseFilter } from "./requests.ts";

export interface Choice {
	group: "all" | "follow" | "word";
	word?: string | undefined;
	creator?:
		| { name: string; platform: DatasetPlatform; account?: string }
		| undefined;
}

/** A followed account's posts: rows name a YouTube channel by its title, an Instagram or TikTok one by its username. */
export const choiceOfAccount = (account: FollowedAccountView): Choice => ({
	group: "follow",
	creator: {
		name:
			account.platform === "youtube"
				? (account.name ?? account.account_id)
				: account.account_id,
		platform: account.platform,
		account: account.id,
	},
});

/**
 * The list a choice asks the daemon for. A creator's name is one service's (two services may each have an account of
 * that name), so a picked creator's service is asked for, whatever service was picked before. A searched word `q`
 * leaves the choice.
 */
export function browseFilter({
	q,
	choice,
	service,
	days,
	sort,
}: {
	q?: string | undefined;
	choice: Choice;
	/** The service button that was pressed; 보관함 also has Facebook, which this list does not. */
	service: ShelfPlatform | undefined;
	days: number | undefined;
	sort: BrowseSort;
}): BrowseFilter {
	const creator = q ? undefined : choice.creator;
	const platform = creator?.platform ?? service;
	return {
		...(q
			? { group: "all" as const, q }
			: { group: choice.group, word: choice.word, creator: creator?.name }),
		platform: platform === "facebook" ? undefined : platform,
		days,
		sort,
	};
}

/** The account a creator's name stands for. */
export const accountOf = (
	accounts: readonly FollowedAccountView[],
	{ name, platform }: { name: string; platform: DatasetPlatform },
) => {
	const id = name.replace(/^@/, "").toLowerCase();
	return accounts.find(
		(a) => a.platform === platform && (a.account_id === id || a.name === name),
	);
};
