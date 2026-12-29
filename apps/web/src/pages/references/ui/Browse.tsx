// 둘러보기: the daemon's one list, drawn as it answers. 전체 has two parts, the followed accounts and kept words first.
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import type { DatasetSummary } from "@fishcut/core/discovery/dataset";
import { REFERENCE_RIGHTS_NOTICE } from "@fishcut/core/document";
import type { ReactNode } from "react";
import { dayClockText } from "@/shared/lib";
import { Button, LoaderIcon } from "@/shared/ui";
import { dayText } from "../lib/card.ts";
import type { Section } from "../lib/sections.ts";
import type { useBrowse } from "../model/use-browse.ts";
import type { CardTools } from "./card-tools.ts";
import { PostCard } from "./PostCard.tsx";
import { ReadError } from "./ReadError.tsx";
import s from "./references.module.css";
import { SectionHead, Wall, WallWait } from "./Wall.tsx";

export function Cards({
	rows,
	tools,
	lead = false,
}: {
	rows: readonly BrowseRow[];
	tools: CardTools;
	/** The page's first card is among them. */
	lead?: boolean;
}) {
	return (
		<Wall>
			{rows.map((row, i) => (
				<PostCard
					key={row.id}
					row={row}
					picture={tools.pictures[row.id]}
					lead={lead && i === 0}
					keep={tools.keepOf(row)}
					action={tools.actionOf(row)}
					onWantPicture={tools.askPicture}
					onCreator={tools.onCreator}
				/>
			))}
		</Wall>
	);
}

/** The words over each part, and what an empty part of this choice says. */
export interface BrowseWords {
	first: string;
	rest: string;
	one: string;
}

export function Browse({
	list,
	tools,
	words,
	mine,
	days,
	onAllDays,
	datasets,
	emptyHint,
}: {
	list: ReturnType<typeof useBrowse>;
	tools: CardTools;
	words: BrowseWords;
	/** An account is followed or a word is kept: only then has 전체 a first part. */
	mine: boolean;
	days: number | undefined;
	onAllDays(): void;
	/** Empty where the datasets have no part in the choice. */
	datasets: readonly DatasetSummary[];
	/** What to do when there is nothing to show. */
	emptyHint: ReactNode;
}) {
	const { sections, page, error } = list;
	const retry = () => void list.reload();
	if (!sections || !page)
		return error ? (
			<ReadError words={error} testId="browse-error" onRetry={retry} />
		) : (
			<WallWait label="둘러보기 목록 불러오는 중" />
		);
	const shown = sections.filter(
		(section) =>
			section.total > 0 || (section.id === "first" && mine && page.total > 0),
	);
	const firstWithRows = shown.find((section) => section.rows.length > 0);
	const collected = datasets
		.map((d) => d.source.collected_at)
		.sort()
		.at(-1);
	return (
		<>
			{page.total === 0 ? (
				<Empty days={days} onAllDays={onAllDays} hint={emptyHint} />
			) : (
				shown.map((section) => (
					<Part
						key={section.id}
						section={section}
						title={words[section.id]}
						tools={tools}
						lead={section === firstWithRows}
						adding={list.adding === section.id}
						onMore={() => void list.more(section.id)}
					/>
				))
			)}
			{error && (
				<ReadError words={error} under testId="browse-error" onRetry={retry} />
			)}
			<footer className={s.foot}>
				{collected && page.total < 24 && (
					<p data-testid="browse-collected">
						데이터셋 자료를 마지막으로 모은 날은{" "}
						<time dateTime={collected} title={dayClockText(collected)}>
							{dayText(collected)}
						</time>
						입니다. 이 Mac에만 있는 자료입니다.
					</p>
				)}
				{page.total > 0 && <p>{REFERENCE_RIGHTS_NOTICE}</p>}
			</footer>
		</>
	);
}

function Part({
	section,
	title,
	tools,
	lead,
	adding,
	onMore,
}: {
	section: Section;
	title: string;
	tools: CardTools;
	lead: boolean;
	adding: boolean;
	onMore(): void;
}) {
	return (
		<section className={s.section} data-testid={`browse-${section.id}`}>
			<SectionHead title={title} count={section.total} />
			{section.total === 0 ? (
				<p className={s.hint}>이 기간에는 없습니다.</p>
			) : (
				<Cards rows={section.rows} tools={tools} lead={lead} />
			)}
			{section.rows.length < section.total && (
				<Button
					className={s.more}
					disabled={adding}
					focusableWhenDisabled
					icon={adding ? <LoaderIcon spinning /> : undefined}
					data-testid={`browse-more-${section.id}`}
					// the last press takes the button away: the focus goes to the first card it brought
					data-then={`[data-testid="browse-${section.id}"] [data-testid="post-card"]`}
					data-then-at={section.rows.length}
					onClick={onMore}
				>
					더 보기
				</Button>
			)}
		</section>
	);
}

/** Nothing to show: why, and what can be done. */
function Empty({
	days,
	onAllDays,
	hint,
}: {
	days: number | undefined;
	onAllDays(): void;
	hint: ReactNode;
}) {
	return (
		<div className={s.message} data-testid="browse-empty">
			<p>
				{days === undefined
					? "아직 볼 자료가 없습니다."
					: `최근 ${days}일에는 여기에 해당하는 자료가 없습니다.`}
			</p>
			{days !== undefined && (
				<Button onClick={onAllDays}>기간을 전체로 보기</Button>
			)}
			{hint}
		</div>
	);
}
