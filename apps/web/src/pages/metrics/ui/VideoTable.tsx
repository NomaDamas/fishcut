// The table of 지표 (#2657): the video pinned at the left, a column for each number the period's videos have, every head
// sorting, seven rows until 전체 is asked for. A press on a row picks its video, whose card stands in the AI 작업실
// (#2658). Private and unlisted posts are listed as rows of their own with their visibility, without a multiple or a
// colour.
import type { UnjudgedVideo } from "@fishcut/core/publishing/metrics-report";
import type {
	CurvePoint,
	WatchCurve,
} from "@fishcut/core/publishing/watch-curve";
import { useEffect, useRef, useState } from "react";
import type { ChannelMetricsRead } from "@/shared/api";
import { serviceName, VISIBILITY_LABEL } from "@/shared/lib";
import { ArrowDownIcon, ArrowUpIcon, NextIcon, PrevIcon } from "@/shared/ui";
import { linePoints } from "../lib/graph.ts";
import { count, NONE } from "../lib/numbers.ts";
import { REMOVED_HINT, removedWords } from "../lib/removed.ts";
import {
	type Column,
	type ColumnId,
	cellNote,
	cellText,
	cellWeak,
	columnServices,
	nextSort,
	type Sort,
	sortRows,
	type TableRow,
} from "../lib/table.ts";
import { TONE_WORD, videoName } from "../lib/words.ts";
import { PostPicture } from "./PostPicture.tsx";
import { SmallCurve } from "./SmallCurve.tsx";
import { SERVICE_ICON } from "./service-icons.tsx";
import s from "./VideoTable.module.css";

/** The rows before 전체 is asked for. */
export const SHOWN_ROWS = 7;

export type Picked = {
	key: string;
	/** Counts a phone's picks made outside the list, each of which brings the line into view. */
	reveal: number;
	/** Picked from outside the page: its whole period is shown, so the video is in it. */
	whole?: boolean;
	/** Picked at a second of its line (시청 유지, #2865). Each press is a new one, so the same second counts again. */
	at?: { readonly second: number } | undefined;
};

export const reducedMotion = () =>
	document.documentElement.dataset.motion === "reduced" ||
	window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * 전체 N편 보기 and back. A phone's video opens under its line, so there a picked video past the seventh row opens the
 * list too, and folding it again lets go of the pick.
 */
export function MoreRows({
	total,
	videos,
	all,
	past = false,
	onAll,
	onPick,
	className,
}: {
	/** Rows of the list, and how many of them are videos (the others are private and unlisted posts). */
	total: number;
	videos: number;
	all: boolean;
	/** The picked video stands past the seventh row. */
	past?: boolean;
	onAll(all: boolean): void;
	onPick?(key: string | undefined): void;
	className?: string;
}) {
	if (total <= SHOWN_ROWS) return null;
	const open = all || past;
	return (
		<button
			type="button"
			className={className}
			aria-expanded={open}
			data-testid="metrics-more"
			onClick={() => {
				onAll(!open);
				if (past) onPick?.(undefined);
			}}
		>
			{open ? `${SHOWN_ROWS}편만 보기` : `전체 ${videos}편 보기`}
		</button>
	);
}

/** Which channels a video went to, and how many times each. */
export function places(
	video: UnjudgedVideo,
	channels: readonly ChannelMetricsRead[],
) {
	const times = new Map<string, number>();
	for (const post of video.posts)
		times.set(post.channelId, (times.get(post.channelId) ?? 0) + 1);
	return [...times].map(([id, count]) => {
		const channel = channels.find((c) => c.id === id);
		const platform = channel?.platform ?? "youtube";
		const gone = removedWords(
			video.posts.filter((post) => post.channelId === id),
		);
		return {
			id,
			platform,
			count,
			say: `${serviceName(platform)} ${channel?.name ?? ""}${count > 1 ? ` ${count}번` : ""}${gone ? ` ${gone}` : ""}`,
		};
	});
}

function Trail({ video }: { video: UnjudgedVideo }) {
	const [first] = video.trail;
	const last = video.trail.at(-1);
	if (video.trail.length < 2 || !first || !last) return NONE;
	return (
		<svg
			className={s.trail}
			role="img"
			aria-label={`조회 ${count(first.views)}에서 ${count(last.views)}`}
			width="64"
			height="18"
			viewBox="0 0 64 18"
		>
			<polyline
				points={linePoints(
					video.trail.map((point) => point.views),
					64,
					18,
				)}
			/>
		</svg>
	);
}

/** 앞의 지표 and 다음 지표: the buttons at the edges of a table wider than its box. */
function useSideways() {
	const box = useRef<HTMLElement>(null);
	const [edges, setEdges] = useState({
		over: false,
		before: false,
		after: false,
	});
	const measure = () => {
		const el = box.current;
		if (!el) return;
		const over = el.scrollWidth - el.clientWidth > 4;
		const before = el.scrollLeft > 4;
		const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
		setEdges((now) =>
			now.over === over && now.before === before && now.after === after
				? now
				: { over, before, after },
		);
	};
	// every render may change the columns, so each one measures again; a resize does too
	useEffect(() => {
		measure();
		const el = box.current;
		if (!el) return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	});
	const move = (way: 1 | -1) => {
		const el = box.current;
		if (!el) return;
		const pin = el.querySelector<HTMLElement>("thead th")?.offsetWidth ?? 0;
		el.scrollBy({
			left: way * (el.clientWidth - pin) * 0.8,
			behavior: reducedMotion() ? "auto" : "smooth",
		});
	};
	return { box, edges, measure, move };
}

export function VideoTable({
	rows,
	columns,
	watch,
	channels,
	everywhere,
	sort,
	onSort,
	all,
	onAll,
	picked,
	onPick,
}: {
	rows: readonly TableRow[];
	columns: readonly Column[];
	/** The curves of the rows by their key and the 평소 line, for the 시청 유지 column. */
	watch?:
		| {
				curves: ReadonlyMap<string, WatchCurve>;
				usual: readonly CurvePoint[];
		  }
		| undefined;
	channels: readonly ChannelMetricsRead[];
	/** Every channel: a column some services do not give names those that do. */
	everywhere: boolean;
	sort: Sort;
	onSort(sort: Sort): void;
	all: boolean;
	onAll(all: boolean): void;
	picked: Picked | undefined;
	onPick(key: string | undefined): void;
}) {
	const { box, edges, measure, move } = useSideways();
	const sorted = sortRows(rows, sort);
	const shown = all ? sorted : sorted.slice(0, SHOWN_ROWS);
	const here = new Set(
		rows.flatMap((row) => row.video.posts.map((post) => post.platform)),
	);

	const head = (id: ColumnId, label: string, hint: string, group?: boolean) => {
		const sorted = sort.column === id;
		const from = everywhere ? columnServices(id, rows) : [];
		const some = from.length > 0 && from.length < here.size;
		return (
			<th
				key={id}
				scope="col"
				data-column={id}
				data-group={group || undefined}
				data-sorted={sorted || undefined}
				aria-sort={
					sorted ? (sort.ascending ? "ascending" : "descending") : undefined
				}
				title={hint || undefined}
			>
				{id === "trail" || id === "curve" ? (
					label
				) : (
					<button
						type="button"
						data-testid={`metrics-sort-${id}`}
						onClick={() => onSort(nextSort(sort, id))}
					>
						<span>
							{label}
							{sorted ? (
								sort.ascending ? (
									<ArrowUpIcon />
								) : (
									<ArrowDownIcon />
								)
							) : null}
						</span>
						{some ? (
							<span
								role="img"
								className={s.from}
								aria-label={`${from.map(serviceName).join(", ")}만`}
							>
								{from.map((platform) => (
									<span key={platform}>{SERVICE_ICON[platform]}</span>
								))}
							</span>
						) : null}
					</button>
				)}
			</th>
		);
	};

	return (
		<>
			<div className={s.frame}>
				<section
					ref={box}
					className={s.wide}
					aria-label="영상 목록, 옆으로 넘겨 봅니다"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls sideways is reached by the keyboard
					tabIndex={0}
					onScroll={measure}
				>
					<table className={s.table} data-testid="metrics-table">
						<thead>
							<tr>
								{head("title", "영상", "")}
								{columns.map((c) => head(c.id, c.label, c.hint, c.group))}
							</tr>
						</thead>
						<tbody>
							{shown.map((row) => {
								const { video, judged } = row;
								const open = picked?.key === row.key;
								const id = video.posts[0]?.videoId;
								const visibility = video.posts[0]?.visibility;
								const gone = removedWords(video.posts);
								const toggle = () => onPick(open ? undefined : row.key);
								return (
									// the title button in the row does the same for the keyboard
									<tr
										key={row.key}
										data-testid={`metrics-video-${id}`}
										data-tone={judged?.tone}
										data-picked={open || undefined}
										data-uncounted={!judged || undefined}
										onClick={(event) => {
											if ((event.target as Element).closest("a, button"))
												return;
											// the focus stands on the picked row, as after a press of its title
											event.currentTarget
												.querySelector("button")
												?.focus({ preventScroll: true });
											toggle();
										}}
									>
										<th scope="row">
											<span className={s.video}>
												<PostPicture picture={video.picture} />
												<span>
													<button
														type="button"
														className={s.name}
														title={videoName(video)}
														aria-pressed={open}
														onClick={toggle}
													>
														{videoName(video)}
													</button>
													<span className={s.places}>
														{places(video, channels).map((place) => (
															<span
																key={place.id}
																className={s.place}
																role="img"
																aria-label={place.say}
																title={place.say}
															>
																{SERVICE_ICON[place.platform]}
																{place.count > 1 ? `×${place.count}` : ""}
															</span>
														))}
														{!judged && visibility ? (
															<em>{VISIBILITY_LABEL[visibility]}</em>
														) : null}
														{gone ? <em title={REMOVED_HINT}>{gone}</em> : null}
													</span>
												</span>
											</span>
										</th>
										{columns.map((column) => {
											const weak = cellWeak(column.id, row);
											const tone = judged?.tone;
											const curve = watch?.curves.get(row.key);
											const chip =
												column.id !== "multiple"
													? undefined
													: tone === "low" || tone === "high"
														? TONE_WORD[tone]
														: tone === "new"
															? "새 영상"
															: undefined;
											return (
												<td
													key={column.id}
													data-column={column.id}
													data-group={column.group || undefined}
													data-sorted={sort.column === column.id || undefined}
													title={cellNote(column.id, row) || undefined}
												>
													{chip ? (
														<span className={s.chip} data-tone={tone}>
															<i aria-hidden="true" />
															{chip}
														</span>
													) : null}
													{column.id === "trail" ? (
														<Trail video={video} />
													) : column.id === "curve" ? (
														watch && curve ? (
															<SmallCurve
																curve={curve}
																usual={watch.usual}
																tone={tone}
															/>
														) : (
															NONE
														)
													) : (
														<span data-weak={weak || undefined}>
															{cellText(column.id, row)}
														</span>
													)}
													{weak && column.id !== "multiple" ? (
														<span className={s.unseen}>, 아래쪽 4분의 1</span>
													) : null}
												</td>
											);
										})}
									</tr>
								);
							})}
						</tbody>
					</table>
				</section>
				{edges.over ? (
					<>
						<button
							type="button"
							className={s.before}
							aria-label="앞의 지표"
							title="앞의 지표"
							aria-disabled={!edges.before || undefined}
							onClick={() => edges.before && move(-1)}
						>
							<PrevIcon size={15} />
						</button>
						<button
							type="button"
							className={s.after}
							aria-label="다음 지표"
							title="다음 지표"
							aria-disabled={!edges.after || undefined}
							onClick={() => edges.after && move(1)}
						>
							<NextIcon size={15} />
						</button>
					</>
				) : null}
			</div>
			<MoreRows
				total={sorted.length}
				videos={sorted.filter((row) => row.judged).length}
				all={all}
				onAll={onAll}
				className={s.more}
			/>
		</>
	);
}
