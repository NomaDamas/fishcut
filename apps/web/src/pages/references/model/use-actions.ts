// What 레퍼런스 찾기 asks the daemon to change (#2660): keeping, following, the kept words and reading accounts again. One
// press at a time: what it says or fails with is kept for the line under the input, and the lists are read again.
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import type { FollowedAccountView } from "@fishcut/core/discovery/follow";
import type { ShelfEntry } from "@fishcut/core/discovery/shelf";
import { useState } from "react";
import { errorMessage } from "@/shared/lib";
import type { Typed } from "../lib/input.ts";
import * as api from "../lib/requests.ts";
import type { Kept } from "../ui/KeptLine.tsx";

/** Said when the bookmark is pressed on a reference a video holds: it looks as if nothing happened. */
const STAYS =
	"담아 둔 것은 풀었습니다. 이걸로 만든 영상이 있어 보관함에는 남습니다.";

export function useActions({
	refresh,
	byId,
	onShow,
	onWords,
	onAnalyse,
}: {
	/** Reads the lists again; settled once 보관함 is read, which is what a card says of a post. */
	refresh(): Promise<unknown>;
	/** What is in 보관함, by id. */
	byId: ReadonlyMap<string, ShelfEntry>;
	/** A followed account is shown. */
	onShow(account: FollowedAccountView): void;
	/** Words written into the input are searched. */
	onWords(words: string): void;
	/** 영상 분석 of this link; why not, when it cannot open it now. */
	onAnalyse(url: string): string | undefined;
}) {
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const [failure, setFailure] = useState("");
	const [kept, setKept] = useState<Kept | null>(null);

	/** One change: what it says is shown, what it fails with too. */
	const act = async (work: () => Promise<string | undefined>) => {
		setBusy(true);
		setFailure("");
		setNotice("");
		try {
			setNotice((await work()) ?? "");
			return true;
		} catch (e) {
			setFailure(errorMessage(e));
			return false;
		} finally {
			// the next press must see what this one changed
			await refresh();
			setBusy(false);
		}
	};

	const follow = (url: string, show: boolean) =>
		act(async () => {
			const answer = await api.followAccount(url);
			const { account } = answer;
			if (show) onShow(account);
			return answer.existing
				? "이미 팔로우한 계정입니다."
				: account.platform === "youtube"
					? `팔로우했습니다. 새 영상 ${answer.added}개`
					: account.platform === "instagram"
						? "팔로우했습니다. 새로 고침을 누르면 읽습니다."
						: "팔로우했습니다. TikTok은 영상 링크를 붙여 넣어 가져옵니다.";
		});

	/** What was written into the one input: words are searched, an account followed, a video's link kept. */
	const send = async (typed: Exclude<Typed, { kind: "empty" | "refused" }>) => {
		setKept(null);
		if (typed.kind === "words") {
			setNotice("");
			setFailure("");
			onWords(typed.words);
			return true;
		}
		if (typed.kind === "account") return follow(typed.url, true);
		return act(async () => {
			const { candidate } = await api.importLink(typed.url);
			const already = !!byId.get(candidate.id)?.candidate;
			const saved = already
				? candidate
				: (await api.saveCandidate(candidate.id)).candidate;
			setKept({ candidate: saved, already });
			return undefined;
		});
	};

	const analyse = (url: string) => setFailure(onAnalyse(url) ?? "");

	/** Keeps the row first: what goes to 영상 분석 is in 보관함. */
	const analyseRow = async (row: BrowseRow) => {
		if (!byId.has(row.id) && !row.saved) {
			const done = await act(async () => {
				await api.keepRow(row);
				return undefined;
			});
			if (!done) return;
		}
		if (row.url) analyse(row.url);
	};

	const keepRow = (row: BrowseRow) =>
		void act(async () => {
			await api.keepRow(row);
			return undefined;
		});
	/** `held`: what 보관함 has of it; a reference a video holds stays there, and that is said. */
	const unsave = (id: string, held: ShelfEntry | undefined) =>
		void act(async () => {
			await api.unsaveCandidate(id);
			// the line of a pasted link would go on saying it is kept
			setKept((line) => (line?.candidate.id === id ? null : line));
			return held?.made.length ? STAYS : undefined;
		});

	const unfollow = (id: string, onGone: () => void) =>
		void act(async () => {
			await api.unfollowAccount(id);
			onGone();
			return "팔로우를 해제했습니다.";
		});
	const refreshFeeds = () =>
		void act(async () => {
			const { results } = await api.refreshFeeds();
			const added = results.reduce((n, r) => n + r.added, 0);
			const failed = results.filter((r) => !r.ok).length;
			return `새로 고쳤습니다. 새 영상 ${added}개${failed ? `, 읽지 못한 계정 ${failed}개` : ""}`;
		});
	const refreshAccount = (account: FollowedAccountView) =>
		void act(async () => {
			const { added } = await api.refreshAccount(account.id);
			return account.platform === "tiktok"
				? "확인함으로 표시했습니다."
				: `새로 고쳤습니다. 새 영상 ${added}개`;
		});

	const addWord = (word: string) =>
		void act(async () => {
			await api.addWord(word);
			return "적어 두었습니다.";
		});
	const removeWord = (word: string, onGone: () => void) =>
		void act(async () => {
			await api.removeWord(word);
			onGone();
			return undefined;
		});

	return {
		busy,
		notice,
		failure,
		/** The line of the last press no longer applies. */
		quiet: () => setNotice(""),
		/** Why something that was asked for is not done. */
		say: setFailure,
		kept,
		dismissKept: () => setKept(null),
		send,
		follow,
		analyse,
		analyseRow,
		keepRow,
		unsave,
		unfollow,
		refreshFeeds,
		refreshAccount,
		addWord,
		removeWord,
	};
}

export type Actions = ReturnType<typeof useActions>;
