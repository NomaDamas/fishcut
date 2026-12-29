// What a word finds (#2660): what is already here, then what each search of the word brings.
import { DISCOVERY_UNSAVED_DAYS } from "@fishcut/core/discovery";
import { candidateRow } from "@fishcut/core/discovery/browse";
import type { ShelfPlatform } from "@fishcut/core/discovery/shelf";
import { Button, LoaderIcon } from "@/shared/ui";
import {
	againLabel,
	PERIOD_WORDS,
	periodOf,
	type SearchService,
} from "../lib/search.ts";
import type { useBrowse } from "../model/use-browse.ts";
import type { Run, Runs } from "../model/use-search.ts";
import { Cards } from "./Browse.tsx";
import type { CardTools } from "./card-tools.ts";
import { ReadError } from "./ReadError.tsx";
import s from "./references.module.css";
import { SectionHead, WallWait } from "./Wall.tsx";

const FOUND_AT: Record<SearchService, string> = {
	youtube: "YouTube",
	instagram: "Instagram 해시태그",
	tiktok: "TikTok 인기 영상",
};
const SEARCH_STATE: Record<string, string> = {
	failed: "검색 실패",
	canceled: "검색 멈춤",
};

export function SearchResults({
	list,
	runs,
	tools,
	service: picked,
	days,
	onStop,
	onAgain,
}: {
	list: ReturnType<typeof useBrowse>;
	runs: Runs;
	tools: CardTools;
	/** The service button that is pressed: what was found elsewhere is not shown. */
	service: ShelfPlatform | undefined;
	/** The screen's period; unset for all of it. */
	days: number | undefined;
	onStop(service: SearchService): void;
	onAgain(service: SearchService): void;
}) {
	const entries = Object.entries(runs) as [SearchService, Run][];
	const found = new Set(
		entries.flatMap(([, run]) => run.candidates.map((c) => c.id)),
	);
	const have = list.sections?.[0];
	const rows = have?.rows.filter((row) => !found.has(row.id)) ?? [];
	const total = have ? have.total - (have.rows.length - rows.length) : 0;
	return (
		<>
			<section className={s.section} data-testid="search-have">
				<SectionHead
					title="가지고 있는 자료"
					count={have ? total : undefined}
				/>
				{!have ? (
					list.error ? (
						<ReadError words={list.error} onRetry={() => void list.reload()} />
					) : (
						<WallWait label="가지고 있는 자료에서 찾는 중" count={6} />
					)
				) : total === 0 ? (
					<p className={s.hint}>가지고 있는 자료에는 이 말이 없습니다.</p>
				) : (
					<Cards rows={rows} tools={tools} lead />
				)}
				{have && have.rows.length < have.total && (
					<Button
						className={s.more}
						disabled={list.adding !== null}
						focusableWhenDisabled
						data-then='[data-testid="search-have"] [data-testid="post-card"]'
						data-then-at={rows.length}
						onClick={() => void list.more(have.id)}
					>
						더 보기
					</Button>
				)}
				{have && list.error && (
					<ReadError
						words={list.error}
						under
						onRetry={() => void list.reload()}
					/>
				)}
			</section>
			{entries.map(([service, run]) =>
				picked && picked !== service ? null : (
					<Found
						key={service}
						service={service}
						run={run}
						tools={tools}
						days={days}
						onStop={() => onStop(service)}
						onAgain={() => onAgain(service)}
					/>
				),
			)}
		</>
	);
}

function Found({
	service,
	run,
	tools,
	days,
	onStop,
	onAgain,
}: {
	service: SearchService;
	run: Run;
	tools: CardTools;
	days: number | undefined;
	onStop(): void;
	onAgain(): void;
}) {
	const { search, candidates, error, done } = run;
	const running = !done;
	const rows = candidates.map((candidate) => candidateRow(candidate));
	const at = FOUND_AT[service];
	const over = PERIOD_WORDS[run.period];
	// the screen's period moved since: searching again is a press, never by itself (the quota)
	const next = periodOf(days, service);
	return (
		<section
			className={s.section}
			data-testid={`search-found-${service}`}
			aria-busy={running}
		>
			<SectionHead
				title={
					running ? (
						<span role="status">
							<LoaderIcon spinning inline size={12} /> {at}에서 찾는 중, {over}
						</span>
					) : (
						`${at}에서 찾은 영상, ${over}`
					)
				}
				// a search the daemon never took has not found nothing
				count={running || !search ? undefined : rows.length}
			>
				{running && search && (
					<Button data-testid="search-stop" onClick={onStop}>
						검색 멈추기
					</Button>
				)}
				{!running && (run.asking || next !== run.period || !search) && (
					<Button
						data-testid="search-again"
						disabled={run.asking}
						focusableWhenDisabled
						onClick={onAgain}
					>
						{againLabel(next)}
					</Button>
				)}
			</SectionHead>
			{error && (
				<p className={s.alert} role="alert">
					{search?.status === "failed" ? `검색 실패: ${error}` : error}
				</p>
			)}
			{search?.warnings?.map((warning) => (
				<p key={warning} className={s.hint} role="status">
					일부 결과: {warning}
				</p>
			))}
			{rows.length > 0 ? (
				<>
					<Cards rows={rows} tools={tools} />
					<p className={`${s.hint} ${s.after}`}>
						담지 않은 영상은 {DISCOVERY_UNSAVED_DAYS}일 뒤 사라집니다.
					</p>
				</>
			) : running ? (
				<WallWait label={`${at}에서 찾는 중`} count={6} />
			) : error ? null : (
				<p className={s.hint}>
					{(search && SEARCH_STATE[search.status]) ?? "찾은 영상이 없습니다."}
				</p>
			)}
		</section>
	);
}
