// The list of 둘러보기 as the daemon cuts it (#2660). 전체 is two windows of one list: the followed accounts and the kept
// words first (`first` of the answer), then everything else; any other choice is one. An answer that comes back after
// the choice changed is dropped.
import type { BrowsePage } from "@fishcut/core/discovery/browse";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/shared/lib";
import { type BrowseFilter, browse, browseParams } from "../lib/requests.ts";
import {
	BROWSE_SHOWN,
	joined,
	moreOf,
	readSections,
	type Section,
} from "../lib/sections.ts";
import { unchanged, useReread } from "./use-reread.ts";

interface Listed {
	key: string;
	page: BrowsePage;
	counts: BrowsePage;
	sections: Section[];
}

export function useBrowse(filter: BrowseFilter, onWordGone?: () => void) {
	const key = browseParams(filter, 0, BROWSE_SHOWN.more);
	const [listed, setListed] = useState<Listed | null>(null);
	const [failed, setFailed] = useState<{ key: string; words: string } | null>(
		null,
	);
	const [adding, setAdding] = useState<Section["id"] | null>(null);
	/** What is shown, ahead of the render that draws it: the read after keeps as many cards. */
	const held = useRef<Listed | null>(null);
	/** The reads of one choice, one after another so that none drops another's answer; a new choice starts its own. */
	const line = useRef({ choice: 0, last: Promise.resolve() });
	const current = useRef({ filter, key });
	current.current = { filter, key };
	const wordGone = useRef(onWordGone);
	wordGone.current = onWordGone;

	const show = useCallback((next: Listed | null) => {
		held.current = next;
		setListed(next);
	}, []);
	/** `still` says whether the choice is the one that was asked about. `work` reports its own failure. */
	const queue = useCallback((work: (still: () => boolean) => Promise<void>) => {
		const { choice, last } = line.current;
		const still = () => line.current.choice === choice;
		const next = last.then(() => (still() ? work(still) : undefined));
		line.current = { choice, last: next };
		return next;
	}, []);
	/** A kept word that the agent or the terminal took away is refused: the screen leaves it. */
	const refused = useCallback((error: unknown, filter: BrowseFilter) => {
		if (!filter.word || (error as Error).cause !== "bad_params") return false;
		wordGone.current?.();
		return true;
	}, []);

	/**
	 * Reads the choice on screen; a reload of the same choice keeps as many cards as are shown. `quiet`: nobody asked,
	 * so a failure leaves what is shown.
	 */
	const reload = useCallback(
		(quiet = false) =>
			queue(async (still) => {
				const { filter, key } = current.current;
				try {
					const answer = await readSections(
						browse,
						filter,
						held.current?.key === key ? held.current.sections : [],
					);
					if (!still()) return;
					show(unchanged(held.current, { key, ...answer }));
					setFailed(null);
				} catch (e) {
					if (!still() || refused(e, filter)) return;
					// with nothing to show, a quiet failure is told too
					if (!quiet || held.current?.key !== key)
						setFailed({ key, words: errorMessage(e) });
				}
			}),
		[queue, show, refused],
	);

	const more = useCallback(
		(id: Section["id"]) => {
			setAdding(id);
			return queue(async (still) => {
				const { filter, key } = current.current;
				const section = held.current?.sections.find((s) => s.id === id);
				const next = section && moreOf(section);
				try {
					if (!next) return;
					const page = await browse(filter, next.offset, next.limit);
					const now = held.current;
					if (!still() || !now) return;
					show({
						...now,
						sections: now.sections.map((s) =>
							s.id === id ? { ...s, rows: joined(s.rows, page.rows) } : s,
						),
					});
					setFailed(null);
				} catch (e) {
					if (still() && !refused(e, filter))
						setFailed({ key, words: errorMessage(e) });
				} finally {
					// the other part's press may be waiting behind this one: its sign is not this one's to take
					if (still()) setAdding((now) => (now === id ? null : now));
				}
			});
		},
		[queue, show, refused],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new choice (its key) is what reads again
	useEffect(() => {
		// what is on its way for the choice before is left: this one does not wait for it
		line.current = {
			choice: line.current.choice + 1,
			last: Promise.resolve(),
		};
		setAdding(null);
		void reload();
	}, [key, reload]);
	const reread = useCallback(() => reload(true), [reload]);
	useReread(reread);

	return {
		page: listed?.page ?? null,
		/** What the buttons count; they keep their numbers while the next choice is read. */
		counts: listed?.counts ?? null,
		/** Null until this choice has been answered. */
		sections: listed?.key === key ? listed.sections : null,
		error: failed?.key === key ? failed.words : null,
		adding,
		more,
		reload: useCallback(() => reload(), [reload]),
		/** A read nobody asked for: a failure leaves what is shown. */
		reread,
	};
}
