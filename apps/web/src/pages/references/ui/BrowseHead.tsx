// The buttons over 둘러보기 (#2660): the groups and the services, and under them the line that goes with what is picked
// (a creator, a word search, the followed accounts or a kept word).
import type { FollowedAccountView } from "@fishcut/core/discovery/follow";
import type { ShelfPlatform } from "@fishcut/core/discovery/shelf";
import type { ProviderState } from "@/shared/api";
import { Button } from "@/shared/ui";
import { accountOf, type Choice, choiceOfAccount } from "../lib/choice.ts";
import { sameWord } from "../lib/input.ts";
import type { SearchService } from "../lib/search.ts";
import { profileLink } from "../lib/services.ts";
import type { Actions } from "../model/use-actions.ts";
import type { useBrowse } from "../model/use-browse.ts";
import type { useWordSearch } from "../model/use-search.ts";
import { Chip, ServiceChoices } from "./Chips.tsx";
import {
	AccountActions,
	AccountChips,
	CreatorActions,
	SearchActions,
} from "./Extras.tsx";
import s from "./references.module.css";

export function BrowseHead({
	counts,
	search,
	choice,
	onChoice,
	onGroup,
	service,
	onService,
	accounts,
	providers,
	days,
	country,
	onCountry,
	onSearch,
	onSearchWord,
	actions,
}: {
	counts: ReturnType<typeof useBrowse>["counts"];
	search: ReturnType<typeof useWordSearch>;
	choice: Choice;
	onChoice(choice: Choice): void;
	/** One of the group buttons: it also ends a search. */
	onGroup(choice: Choice): void;
	service: ShelfPlatform | undefined;
	onService(service: ShelfPlatform | undefined): void;
	accounts: {
		data: FollowedAccountView[] | null;
		error: string | null;
		reload(): unknown;
	};
	providers: readonly ProviderState[];
	/** The screen's period; unset for all of it. */
	days: number | undefined;
	country: string;
	onCountry(country: string): void;
	/** Searches the word on screen at one more service. */
	onSearch(service: SearchService): void;
	/** Searches YouTube for a kept word. */
	onSearchWord(word: string): void;
	actions: Actions;
}) {
	const { busy } = actions;
	const words = counts?.groups.words ?? [];
	const creator = choice.creator;
	// with a maker picked the counts are of that maker's service only, while a press on a group shows every service
	const counted = !creator || !!search.word;
	const followed = creator
		? accountOf(accounts.data ?? [], creator)
		: undefined;
	const account = creator?.account
		? accounts.data?.find((a) => a.id === creator.account)
		: undefined;
	const unfollow = (target: FollowedAccountView) =>
		actions.unfollow(target.id, () => {
			if (choice.creator?.account === target.id) onChoice({ group: "follow" });
		});
	return (
		<>
			<div className={s.row}>
				<div className={s.chips} data-testid="references-groups">
					<Chip
						pressed={!search.word && choice.group === "all" && !creator}
						count={counted ? counts?.groups.all : undefined}
						testId="group-all"
						onPress={() => onGroup({ group: "all" })}
					>
						전체
					</Chip>
					<Chip
						pressed={!search.word && choice.group === "follow"}
						count={counted ? counts?.groups.follow : undefined}
						testId="group-follow"
						onPress={() => onGroup({ group: "follow" })}
					>
						팔로우
					</Chip>
					{words.map(({ word, count }) => (
						<Chip
							key={word}
							pressed={!search.word && choice.word === word}
							count={counted ? count : undefined}
							testId="group-word"
							onPress={() => onGroup({ group: "word", word })}
						>
							{word}
						</Chip>
					))}
					{search.word && (
						<Chip pressed testId="group-search" onPress={() => {}}>
							“{search.word}”
						</Chip>
					)}
				</div>
				<ServiceChoices
					choices={(counts?.platforms ?? []).filter(
						(p) => p.count > 0 || p.id === service,
					)}
					value={service}
					onPick={onService}
				/>
			</div>
			{creator && !creator.account ? (
				<CreatorActions
					name={creator.name}
					followed={!!followed}
					followable={!!profileLink(creator.platform, creator.name)}
					busy={busy}
					onDrop={() => onChoice({ group: "all" })}
					onFollow={() => {
						const link = profileLink(creator.platform, creator.name);
						if (link) void actions.follow(link, false);
					}}
					onUnfollow={() => followed && unfollow(followed)}
				/>
			) : search.word ? (
				<SearchActions
					word={search.word}
					kept={words.some((w) => sameWord(w.word, search.word ?? ""))}
					providers={providers}
					ran={Object.keys(search.runs) as SearchService[]}
					days={days}
					country={country}
					onCountry={onCountry}
					busy={busy}
					onKeep={() => actions.addWord(search.word ?? "")}
					onAlso={onSearch}
					onClear={() => search.clear()}
				/>
			) : choice.group === "follow" && !accounts.data ? (
				// not read yet: it must not read as no account
				accounts.error && (
					<p className={s.line} role="alert">
						<span className={s.alert}>{accounts.error}</span>
						<Button onClick={() => void accounts.reload()}>다시 읽기</Button>
					</p>
				)
			) : choice.group === "follow" ? (
				<>
					<AccountChips
						accounts={accounts.data ?? []}
						picked={creator?.account}
						busy={busy}
						onPick={(a) =>
							onChoice(a ? choiceOfAccount(a) : { group: "follow" })
						}
						onRefreshFeeds={actions.refreshFeeds}
					/>
					{account && (
						<AccountActions
							account={account}
							busy={busy}
							onRefresh={() => actions.refreshAccount(account)}
							onUnfollow={() => unfollow(account)}
						/>
					)}
				</>
			) : choice.group === "word" && choice.word ? (
				<div className={s.chips}>
					<Chip
						testId="references-search-word"
						onPress={() => onSearchWord(choice.word ?? "")}
					>
						YouTube에서 새로 찾기
					</Chip>
					<Chip
						disabled={busy}
						testId="references-remove-word"
						onPress={() =>
							actions.removeWord(choice.word ?? "", () =>
								onChoice({ group: "all" }),
							)
						}
					>
						이 말 빼기
					</Chip>
				</div>
			) : null}
		</>
	);
}
