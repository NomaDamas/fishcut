// The words a person searched in 레퍼런스 찾기 (#2660): YouTube at once, Instagram hashtags and TikTok trends by their own
// buttons. Each is one search of the daemon's; its candidates are read while it runs. A search of the window that is
// still running when the screen opens comes back.
import {
	DISCOVERY_IMPORT_PROVIDER,
	type DiscoveryCandidateView,
	type DiscoveryPeriod,
	type DiscoverySearch,
} from "@fishcut/core/discovery";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/shared/lib";
import {
	cancelSearch,
	results,
	searches,
	searchOf,
	startSearch,
} from "../lib/requests.ts";
import { SEARCH_PROVIDERS, type SearchService } from "../lib/search.ts";

/** The wait between two reads while a search runs: its candidates come in one by one. */
const READ_MS = 1500;

export interface Run {
	/** What was asked for, also of a search that was refused. */
	period: DiscoveryPeriod;
	/** Null while the request that starts it is on its way, or when it was refused. */
	search: DiscoverySearch | null;
	candidates: DiscoveryCandidateView[];
	error: string | null;
	/** It ended and its candidates are read. */
	done: boolean;
	/** It is being searched again and the daemon has not answered: what was found before is still shown. */
	asking: boolean;
}

export type Runs = Partial<Record<SearchService, Run>>;

const EMPTY: Run = {
	period: "all",
	search: null,
	candidates: [],
	error: null,
	done: false,
	asking: false,
};

export function useWordSearch() {
	const [word, setWord] = useState<string | null>(null);
	const [runs, setRuns] = useState<Runs>({});
	/** Each new word is a new turn: what an earlier one still brings is dropped. */
	const turn = useRef(0);
	const current = useRef(runs);
	current.current = runs;
	const reading = useRef(false);
	const patch = useCallback((service: SearchService, next: Partial<Run>) => {
		setRuns((now) => ({
			...now,
			[service]: { ...(now[service] ?? EMPTY), ...next },
		}));
	}, []);

	const read = useCallback(async () => {
		if (reading.current) return;
		reading.current = true;
		const mine = turn.current;
		try {
			for (const [service, run] of Object.entries(current.current) as [
				SearchService,
				Run,
			][]) {
				if (!run.search || run.done) continue;
				try {
					const { search } = await searchOf(run.search.id);
					const { candidates } = await results(search.id);
					if (mine !== turn.current) return;
					patch(service, {
						search,
						candidates,
						done: search.status !== "running",
						error: search.error,
					});
				} catch (e) {
					if (mine !== turn.current) return;
					patch(service, { error: errorMessage(e), done: true });
				}
			}
		} finally {
			reading.current = false;
		}
	}, [patch]);

	const run = useCallback(
		async (
			service: SearchService,
			words: string,
			period: DiscoveryPeriod,
			country?: string,
		) => {
			const mine = turn.current;
			// a search that ended stays as it is until the daemon takes the new one: it refuses a press that comes
			// too soon after the last, or past the day's limit
			const before = current.current[service];
			if (before?.asking) return;
			if (before?.done)
				patch(service, { asking: true, error: before.search?.error ?? null });
			else patch(service, { ...EMPTY, period });
			try {
				const { search } = await startSearch({
					query: words,
					platform: service,
					provider: SEARCH_PROVIDERS[service],
					country_code: country,
					period,
				});
				if (mine !== turn.current) return;
				patch(service, { ...EMPTY, period, search });
				void read();
			} catch (e) {
				if (mine !== turn.current) return;
				patch(service, { error: errorMessage(e), done: true, asking: false });
			}
		},
		[patch, read],
	);

	const begin = useCallback((words: string) => {
		turn.current++;
		current.current = {};
		setWord(words);
		setRuns({});
	}, []);
	const clear = useCallback(() => {
		turn.current++;
		current.current = {};
		setWord(null);
		setRuns({});
	}, []);
	const stop = useCallback(
		async (service: SearchService) => {
			const id = current.current[service]?.search?.id;
			if (!id) return;
			try {
				await cancelSearch(id);
			} catch (e) {
				patch(service, { error: errorMessage(e) });
			}
			await read();
		},
		[patch, read],
	);

	const waiting = Object.values(runs).some((r) => r.search && !r.done);
	useEffect(() => {
		if (!waiting) return;
		const timer = setInterval(() => void read(), READ_MS);
		return () => clearInterval(timer);
	}, [waiting, read]);

	// a search still running is shown again; one that ended is in 둘러보기 once its words are kept
	useEffect(() => {
		let here = true;
		void searches().then(
			({ searches }) => {
				const open = searches.find(
					(s) =>
						s.status === "running" && s.provider !== DISCOVERY_IMPORT_PROVIDER,
				);
				if (!here || !open || turn.current !== 0) return;
				setWord(open.query);
				setRuns({
					[open.platform]: { ...EMPTY, period: open.period, search: open },
				});
			},
			() => {},
		);
		return () => {
			here = false;
		};
	}, []);

	return { word, runs, begin, run, stop, clear };
}
