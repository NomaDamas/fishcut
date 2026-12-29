// The videos of 지표 on a phone (#2520): a line each instead of a row, because a table this wide hides its numbers past
// the edge of a phone. A line opens its video under it, and the orders are the table's columns people sort by.
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import type { ChannelMetricsRead } from "@/shared/api";
import { VISIBILITY_LABEL } from "@/shared/lib";
import { ChevronDownIcon } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import { dateLabel, times } from "../lib/numbers.ts";
import { REMOVED_HINT, removedWords } from "../lib/removed.ts";
import {
	COLUMNS,
	type ColumnId,
	cellText,
	columnValue,
	FIRST_SORT,
	type Sort,
	sortRows,
	type TableRow,
} from "../lib/table.ts";
import { TONE_WORD, videoName, viewWords } from "../lib/words.ts";
import { PostPicture } from "./PostPicture.tsx";
import { SERVICE_ICON } from "./service-icons.tsx";
import s from "./VideoLines.module.css";
import {
	MoreRows,
	type Picked,
	places,
	reducedMotion,
	SHOWN_ROWS,
} from "./VideoTable.tsx";

/** Brings the picked line (`data-picked`) of `box` into view each time it is picked from outside the list. */
function useReveal(
	box: RefObject<HTMLElement | null>,
	reveal: number | undefined,
) {
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a new pick brings it into view
	useEffect(() => {
		if (!reveal) return;
		const line = box.current?.querySelector<HTMLElement>(
			'[data-picked="true"]',
		);
		// a detail as tall as the screen would have its own head cut off in the middle of it
		const tall = line && line.offsetHeight > window.innerHeight * 0.7;
		line?.scrollIntoView({
			block: tall ? "start" : "center",
			inline: "nearest",
			behavior: reducedMotion() ? "auto" : "smooth",
		});
	}, [reveal]);
}

/** The orders a phone offers; each is a column of the table. */
const ORDERS: readonly (readonly [ColumnId, string])[] = [
	["date", "최근 게시 순"],
	["views", "조회 많은 순"],
	["multiple", "평소 대비 큰 순"],
	["shareRate", "공유 비율 높은 순"],
	["avgWatchSeconds", "평균 시청 긴 순"],
	["likes", "좋아요 많은 순"],
];

export function VideoLines({
	rows,
	every,
	channels,
	sort,
	onSort,
	all,
	onAll,
	picked,
	onPick,
	detail,
}: {
	rows: readonly TableRow[];
	/** The rows before the filters: an order stands when one of them has its number. */
	every: readonly TableRow[];
	channels: readonly ChannelMetricsRead[];
	sort: Sort;
	onSort(sort: Sort): void;
	all: boolean;
	onAll(all: boolean): void;
	picked: Picked | undefined;
	onPick(key: string | undefined): void;
	/** What stands under the picked line. */
	detail: ReactNode;
}) {
	const list = useRef<HTMLUListElement>(null);
	useReveal(list, picked?.reveal);
	const offered = ORDERS.filter(([id]) =>
		every.some((row) => columnValue(id, row) !== undefined),
	);
	// an order chosen on a channel that had its number waits there
	const order = offered.some(([id]) => id === sort.column) ? sort : FIRST_SORT;
	const sorted = sortRows(rows, order);
	const past = sorted.findIndex((row) => row.key === picked?.key) >= SHOWN_ROWS;
	const shown = all || past ? sorted : sorted.slice(0, SHOWN_ROWS);
	// the number the lines are ordered by is on each line
	const extra =
		order.column === "shareRate" ||
		order.column === "avgWatchSeconds" ||
		order.column === "likes"
			? order.column
			: undefined;
	const extraLabel = COLUMNS.find((c) => c.id === extra)?.label;
	return (
		<>
			<Select
				className={s.order}
				aria-label="영상 순서"
				data-testid="metrics-order"
				value={offered.find(([id]) => id === order.column)?.[0] ?? "date"}
				onPick={(column) => onSort({ column, ascending: false })}
				options={offered}
			/>
			<ul ref={list} className={s.lines}>
				{shown.map((row) => {
					const { video, judged } = row;
					const open = picked?.key === row.key;
					const visibility = video.posts[0]?.visibility;
					const tone = judged?.tone;
					const gone = removedWords(video.posts);
					return (
						<li
							key={row.key}
							data-testid={`metrics-video-${video.posts[0]?.videoId}`}
							data-tone={tone}
							data-picked={open || undefined}
						>
							<button
								type="button"
								aria-expanded={open}
								onClick={() => onPick(open ? undefined : row.key)}
							>
								<PostPicture picture={video.picture} />
								<span className={s.words}>
									<strong>{videoName(video)}</strong>
									<span>
										{viewWords(video.values.views?.value)}
										{judged?.multiple === undefined ? null : (
											<em data-tone={tone}>
												{tone === "low" || tone === "high"
													? `${TONE_WORD[tone]}, `
													: ""}
												평소의 {times(judged.multiple)}
											</em>
										)}
									</span>
									{extra ? (
										<span>
											{extraLabel} {cellText(extra, row)}
										</span>
									) : null}
									<small>
										{places(video, channels).map((place) => (
											<span key={place.id} role="img" aria-label={place.say}>
												{SERVICE_ICON[place.platform]}
											</span>
										))}
										<span title={gone ? REMOVED_HINT : undefined}>
											{dateLabel(video.publishedAt)}
											{!judged && visibility
												? `, ${VISIBILITY_LABEL[visibility]}`
												: ""}
											{tone === "new" ? ", 새 영상" : ""}
											{gone ? `, ${gone}` : ""}
										</span>
									</small>
								</span>
								<ChevronDownIcon size={14} />
							</button>
							{open ? (
								<div className={s.detail} data-testid="metrics-detail">
									{detail}
								</div>
							) : null}
						</li>
					);
				})}
			</ul>
			<MoreRows
				total={sorted.length}
				videos={sorted.filter((row) => row.judged).length}
				all={all}
				past={past}
				onAll={onAll}
				onPick={onPick}
				className={s.more}
			/>
		</>
	);
}
