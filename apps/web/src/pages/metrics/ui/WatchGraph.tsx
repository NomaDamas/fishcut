// 시청 유지 (#2865): what was left at each second, a line a video, 평소 the thick one over them. The lines are drawn once for
// a report and its filters; what follows the pointer (one line, a dot, the tip) is a layer of its own, so a few hundred
// lines stay still under it. For the keyboard and a screen reader each line is a button on its place at 10 seconds.
import type { ReportVideo } from "@fishcut/core/publishing/metrics-report";
import {
	type CurvePoint,
	EARLY_LEFT_SECOND,
	usualLeftAt,
	type WatchCurve,
} from "@fishcut/core/publishing/watch-curve";
import {
	type MouseEvent,
	memo,
	type ReactNode,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { captionAt, knownCaptions } from "../lib/captions.ts";
import type { UsualWatch, WatchView } from "../lib/curves.ts";
import { passes } from "../lib/table.ts";
import {
	curveEnd,
	drawnPoints,
	endWords,
	fromTop,
	LEFT_LINES,
	leftOn,
	linePath,
	nearestLine,
	PLOT_HEIGHT,
	type Plot,
	type Spot,
	secondLabels,
	spotOf,
	tipPlace,
} from "../lib/watch.ts";
import { leftWords, lineLabel } from "../lib/watch-words.ts";
import { type Tone, videoName } from "../lib/words.ts";
import { stepBars } from "./bar-keys.ts";
import { Thumb } from "./Thumb.tsx";
import s from "./WatchGraph.module.css";

/** The tones that have a colour of their own; every other line is quiet. */
const look = ({ tone }: ReportVideo) =>
	tone === "low" || tone === "high" ? tone : "quiet";

/** Lines in the plot's stretched box. */
const Strokes = ({
	className,
	children,
}: {
	className?: string | undefined;
	children: ReactNode;
}) => (
	<svg
		aria-hidden="true"
		className={className ? `${s.strokes} ${className}` : s.strokes}
		viewBox="0 0 1000 1000"
		preserveAspectRatio="none"
	>
		{children}
	</svg>
);

const pathOf = (curve: WatchCurve, across: number) =>
	linePath(drawnPoints(curve), across);

/** Every video's line, those of one look as one path, and 평소 over them. */
const Lines = memo(function Lines({
	view,
	usual,
	faded,
}: {
	view: WatchView;
	usual: readonly CurvePoint[];
	faded: ReadonlySet<string>;
}) {
	const paths = [true, false].flatMap((out) =>
		(["quiet", "low", "high"] as const).map((own) => ({
			own,
			out,
			d: view.drawn
				.filter((v) => look(v) === own && faded.has(v.key) === out)
				.map((v) => {
					const curve = view.curves.get(v.key);
					return curve ? pathOf(curve, view.across) : "";
				})
				.join(""),
		})),
	);
	const line = linePath(
		usual.filter((point) => point.second <= view.across),
		view.across,
	);
	return (
		<Strokes className={s.still}>
			{paths.map(({ own, out, d }) =>
				d ? (
					<path
						key={`${own}${out}`}
						data-look={own}
						data-faded={out || undefined}
						d={d}
					/>
				) : null,
			)}
			{line ? (
				<>
					<path className={s.halo} d={line} />
					<path className={s.usual} data-testid="metrics-usual-line" d={line} />
				</>
			) : null}
		</Strokes>
	);
});

/** One line over the still ones, drawn when the line changes and not at each move along it. */
const OwnLine = memo(function OwnLine({
	curve,
	across,
	own,
	picked = false,
}: {
	curve: WatchCurve;
	across: number;
	own: ReturnType<typeof look>;
	picked?: boolean;
}) {
	const d = pathOf(curve, across);
	return (
		<Strokes>
			{picked ? <path className={s.halo} d={d} /> : null}
			<path
				className={picked ? s.picked : s.over}
				data-look={own}
				data-testid={picked ? "metrics-picked-line" : undefined}
				d={d}
			/>
		</Strokes>
	);
});

/** A button on each line, one tab stop for all: the last focused, else the newest. */
const Stops = memo(function Stops({
	drawn,
	videos,
	curves,
	across,
	picked,
	onPick,
	onFocus,
	onBlur,
}: {
	drawn: readonly ReportVideo[];
	/** Those of `drawn` with a button. */
	videos: readonly ReportVideo[];
	curves: ReadonlyMap<string, WatchCurve>;
	across: number;
	picked: string | undefined;
	onPick(key: string): void;
	onFocus(key: string): void;
	onBlur(): void;
}) {
	const [focused, setFocused] = useState<{ key: string; here: boolean }>();
	// a faded line has a button while its video is picked: Enter lets the video go, and the button stands until the focus
	// has left it, which would go to the top of the page with it
	const stops = focused?.here
		? drawn.filter((v) => v.key === focused.key || videos.includes(v))
		: videos;
	const stop = stops.some((v) => v.key === focused?.key)
		? focused?.key
		: stops.at(-1)?.key;
	return stops.map((video, i) => {
		const curve = curves.get(video.key);
		if (!curve) return null;
		const second = Math.min(EARLY_LEFT_SECOND, curveEnd(curve));
		return (
			<button
				key={video.key}
				type="button"
				data-bar
				data-key={video.key}
				data-testid={`metrics-line-${video.posts[0]?.videoId}`}
				tabIndex={video.key === stop ? 0 : -1}
				aria-label={lineLabel(video, curve)}
				aria-pressed={picked === video.key}
				className={s.stop}
				style={{
					left: `${(second / across) * 100}%`,
					top: `${fromTop(leftOn(curve, second) ?? 0) * 100}%`,
				}}
				onClick={() => onPick(video.key)}
				onKeyDown={(event) => stepBars(event, i)}
				onFocus={() => {
					setFocused({ key: video.key, here: true });
					onFocus(video.key);
				}}
				onBlur={({ currentTarget }) => {
					// while another window is in front the button is still the one this window comes back to
					const here = document.activeElement === currentTarget;
					setFocused({ key: video.key, here });
					onBlur();
				}}
			/>
		);
	});
});

/** The line under the pointer or the focus, at a second. */
type Over = {
	key: string;
	second: number;
	/** Where the pointer is; the focus has none. */
	pointer?: Spot;
};

/** What follows the pointer and the focus: the nearest line thicker, its dot, and the tip. */
function Reach({
	videos,
	view,
	plot,
	pool,
	picked,
	onPick,
}: {
	/** The videos a press takes: those the filters leave, and the picked one. */
	videos: readonly ReportVideo[];
	view: WatchView;
	plot: Plot;
	pool: UsualWatch["pool"];
	picked: string | undefined;
	onPick(key: string, second?: number): void;
}) {
	const [over, setOver] = useState<Over>();
	const box = useRef<HTMLDivElement>(null);
	// a press moves the focus to its line's button, and the tip stays at the second that was pressed
	const pressing = useRef(false);
	const lines = useMemo(
		() =>
			videos.flatMap((video) => {
				const curve = view.curves.get(video.key);
				return curve ? [[video.key, curve] as const] : [];
			}),
		[videos, view],
	);
	const under = ({
		clientX,
		clientY,
		currentTarget,
	}: MouseEvent<HTMLElement>): Over | undefined => {
		const { left, top } = currentTarget.getBoundingClientRect();
		const pointer = { x: clientX - left, y: clientY - top };
		const line = nearestLine(lines, pointer, plot);
		return line && { key: line.key, second: line.second, pointer };
	};
	const focus = useMemo(
		() => ({
			on: (key: string) => {
				if (pressing.current) return;
				const curve = view.curves.get(key);
				if (curve)
					setOver({
						key,
						second: Math.min(EARLY_LEFT_SECOND, curveEnd(curve)),
					});
			},
			off: () => setOver((now) => (now?.pointer ? now : undefined)),
		}),
		[view],
	);
	const video =
		over &&
		(over.pointer ? videos : view.drawn).find((v) => v.key === over.key);
	const curve = video && view.curves.get(video.key);
	const left = curve && leftOn(curve, over.second);
	// the card may have asked for them; a pointer going by does not
	const spoken = curve && knownCaptions(curve.postId)?.lines;
	const caption =
		spoken && over && captionAt(spoken, over.second, curve.seconds);
	const dot =
		left === undefined || !over
			? undefined
			: spotOf({ second: over.second, left }, plot);
	return (
		<div ref={box} className={s.reach}>
			{curve ? (
				<OwnLine curve={curve} across={view.across} own={look(video)} />
			) : null}
			<Stops
				drawn={view.drawn}
				videos={videos}
				curves={view.curves}
				across={view.across}
				picked={picked}
				onPick={onPick}
				onFocus={focus.on}
				onBlur={focus.off}
			/>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the lines' buttons do the same for the keyboard */}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a line is pressed where it is seen; its button has the name */}
			<div
				className={s.surface}
				data-testid="metrics-watch-surface"
				data-over={dot ? true : undefined}
				onPointerMove={(event) => {
					// a finger has nothing to hover
					if (event.pointerType !== "touch") setOver(under(event));
				}}
				onPointerLeave={() => setOver(undefined)}
				onClick={(event) => {
					const line = under(event);
					if (!line) return;
					pressing.current = true;
					box.current
						?.querySelector<HTMLElement>(`[data-key="${CSS.escape(line.key)}"]`)
						?.focus({ preventScroll: true });
					pressing.current = false;
					onPick(line.key, line.second);
				}}
			/>
			{video && dot && left !== undefined ? (
				<>
					<div aria-hidden="true" className={s.at} style={{ left: dot.x }} />
					<div
						aria-hidden="true"
						className={s.dot}
						data-look={look(video)}
						style={{ left: dot.x, top: dot.y }}
					/>
					<div
						aria-hidden="true"
						className={s.tip}
						data-testid="metrics-watch-tip"
						style={tipPlace(over.pointer ? [dot, over.pointer] : [dot], plot)}
					>
						<Thumb className={s.tipPicture} picture={video.picture} />
						<div>
							<strong>{videoName(video)}</strong>
							<div>
								{leftWords(over.second, left, usualLeftAt(pool, over.second))}
							</div>
							{caption ? <div className={s.said}>「{caption}」</div> : null}
						</div>
					</div>
				</>
			) : null}
		</div>
	);
}

/** The width of an element, for what is placed in px. */
function useWidth() {
	const box = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		const measure = () => setWidth(el.clientWidth);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	return { box, width };
}

export function WatchGraph({
	view,
	usual,
	tone,
	day,
	picked,
	onPick,
}: {
	view: WatchView;
	usual: UsualWatch;
	tone: Tone | undefined;
	day: string | undefined;
	picked: string | undefined;
	/** A press on a line says the second; the keyboard's says none. */
	onPick(key: string, second?: number): void;
}) {
	const { box, width } = useWidth();
	const plot = useMemo(
		() => ({ width, height: PLOT_HEIGHT, across: view.across }),
		[width, view],
	);
	const faded = useMemo(
		() =>
			new Set(
				view.drawn
					.filter((video) => !passes({ video, judged: video }, tone, day))
					.map((video) => video.key),
			),
		[view, tone, day],
	);
	const videos = useMemo(
		() => view.drawn.filter((v) => !faded.has(v.key) || v.key === picked),
		[view, faded, picked],
	);
	const own = view.drawn.find((video) => video.key === picked);
	const curve = own && view.curves.get(own.key);
	const words = endWords(
		{
			usual: usual.line.findLast((point) => point.second <= view.across),
			picked: curve?.points.at(-1),
		},
		plot,
	);
	return (
		<fieldset
			className={s.graph}
			aria-label="초마다 남은 비율"
			data-testid="metrics-graph-watch"
		>
			{LEFT_LINES.map((left) => (
				<div
					key={left}
					aria-hidden="true"
					className={s.line}
					data-base={left === 100 || undefined}
					style={{ top: fromTop(left) * PLOT_HEIGHT }}
				>
					<span>{left}%</span>
				</div>
			))}
			<div ref={box} className={s.plot}>
				{width
					? secondLabels(view.across, width).map((second) => (
							<span
								key={second}
								aria-hidden="true"
								className={s.second}
								data-last={second === view.across || undefined}
								style={{ left: `${(second / view.across) * 100}%` }}
							>
								{second}초
							</span>
						))
					: null}
				<Lines view={view} usual={usual.line} faded={faded} />
				{own && curve ? (
					<OwnLine curve={curve} across={view.across} own={look(own)} picked />
				) : null}
				{width && words.usual ? (
					<span
						aria-hidden="true"
						className={s.word}
						data-testid="metrics-usual-word"
						style={words.usual}
					>
						평소
					</span>
				) : null}
				{width && own && words.picked ? (
					<span
						aria-hidden="true"
						className={s.word}
						data-look={look(own)}
						data-testid="metrics-picked-word"
						style={words.picked}
					>
						고른 영상
					</span>
				) : null}
				<Reach
					videos={videos}
					view={view}
					plot={plot}
					pool={usual.pool}
					picked={picked}
					onPick={onPick}
				/>
			</div>
		</fieldset>
	);
}
