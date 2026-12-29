// 「몇 초에 나갔나」 on the picked video's card (#2865): its curve over 평소, a second chosen on it, and the places where more
// left than usual. The second is the card's (`useSecond`), so moving it draws the card's few lines and never the page.
import type { ChannelMetricVideo } from "@fishcut/core/publishing/metrics-read";
import {
	type NoCurveReason,
	usualLeftAt,
} from "@fishcut/core/publishing/watch-curve";
import { memo, useId, useState } from "react";
import type { ChannelMetricsRead } from "@/shared/api";
import { serviceName } from "@/shared/lib";
import { Slider } from "@/shared/ui";
import { type Captions, captionAt, captionsBetween } from "../lib/captions.ts";
import type { CardWatch } from "../lib/curves.ts";
import { wholePercent } from "../lib/numbers.ts";
import {
	cardTop,
	curveEnd,
	drawnPoints,
	firstSecond,
	fromTop,
	keptUnder,
	leftOn,
	linePath,
	partOf,
	SECOND_STEP,
} from "../lib/watch.ts";
import {
	dropWords,
	leftWords,
	noCurveWords,
	secondWord,
} from "../lib/watch-words.ts";
import { SERVICE_ICON } from "./service-icons.tsx";
import s from "./WatchCurve.module.css";

/** A second pressed in the graph; each press is a new one. */
export type At = { readonly second: number } | undefined;

/** The second the card stands at: where it was moved to, until another is pressed in the graph. */
export function useSecond(
	watch: CardWatch | undefined,
	at: At,
): [second: number, choose: (second: number) => void] {
	const [moved, setMoved] = useState<{ of: At; second: number }>();
	const own = moved && moved.of === at ? moved.second : undefined;
	return [
		watch ? firstSecond(own ?? at?.second, watch.curve, watch.drops) : 0,
		(second) => setMoved({ of: at, second }),
	];
}

const Picture = memo(function Picture({ curve, usual, drops }: CardWatch) {
	const top = cardTop(curve);
	const path = (points: Parameters<typeof linePath>[0]) =>
		linePath(keptUnder(points, top), curve.seconds, top);
	const own = path(drawnPoints(curve));
	const end = ((curveEnd(curve) / curve.seconds) * 1000).toFixed(1);
	return (
		<>
			<svg
				className={s.picture}
				aria-hidden="true"
				viewBox="0 0 1000 1000"
				preserveAspectRatio="none"
			>
				<path className={s.base} d="M0 1000H1000" />
				<path className={s.base} d={`M0 ${fromTop(100, top) * 1000}H1000`} />
				<path className={s.fill} d={`${own}L${end} 1000L0 1000Z`} />
				<path
					className={s.usual}
					d={path(usual.line.filter((point) => point.second <= curve.seconds))}
				/>
				<path className={s.own} data-testid="metrics-curve-line" d={own} />
				<path
					className={s.lost}
					data-testid="metrics-curve-lost"
					d={drops
						.map(({ from, to }) => path(partOf(curve, from, to)))
						.join("")}
				/>
			</svg>
			<span
				aria-hidden="true"
				className={s.hundred}
				style={{ top: `${fromTop(100, top) * 100}%` }}
			>
				100%
			</span>
		</>
	);
});

/** The document may have been edited after the video went up. */
const AS_IT_IS_NOW =
	"지금 프로젝트의 자막입니다. 올린 뒤에 고쳤으면 영상의 말과 다를 수 있습니다.";

export function WatchCurve({
	watch,
	channels,
	captions,
	second,
	onSecond,
}: {
	watch: CardWatch;
	channels: readonly ChannelMetricsRead[];
	/** The caption lines of the post the curve is of, once they are known. */
	captions?: Captions["lines"];
	second: number;
	onSecond(second: number): void;
}) {
	const { curve, post, edition, named, usual, usualWord, drops } = watch;
	const title = useId();
	const channel = named && channels.find((c) => c.id === post.channelId);
	const end = curveEnd(curve);
	const left = leftOn(curve, second) ?? 0;
	const theirs = usualLeftAt(usual.pool, second);
	const caption = captions && captionAt(captions, second, curve.seconds);
	const quote = caption && `「${caption}」`;
	return (
		<section
			className={s.watch}
			aria-labelledby={title}
			data-testid="metrics-curve"
		>
			<header className={s.head}>
				<h3 id={title}>몇 초에 나갔나</h3>
				{usual.line.length ? (
					<span className={s.key}>
						<i aria-hidden="true" />
						{usualWord}
					</span>
				) : null}
			</header>
			{channel ? (
				<p className={s.of} data-testid="metrics-curve-post">
					{SERVICE_ICON[channel.platform]}
					{serviceName(channel.platform)} {channel.name}
					{edition ? ` ${edition}판` : ""}
				</p>
			) : null}
			<div className={s.plot}>
				<Picture {...watch} />
				{/* a curve that stops before the video's end is chosen on as far as it goes */}
				<div
					className={s.reach}
					style={{ width: `${(end / curve.seconds) * 100}%` }}
				>
					<Slider
						aria-label="영상의 시각"
						data-testid="metrics-curve-slider"
						value={second}
						max={end}
						step={SECOND_STEP}
						valueText={[leftWords(second, left, theirs), quote]
							.filter(Boolean)
							.join(", ")}
						onValueChange={onSecond}
					>
						<span className={s.at} />
						<span
							className={s.dot}
							style={{ top: `${fromTop(left, cardTop(curve)) * 100}%` }}
						/>
					</Slider>
				</div>
			</div>
			<div className={s.seconds} aria-hidden="true">
				<span>0초</span>
				<span>{secondWord(Math.round(curve.seconds / 2))}</span>
				<span>{secondWord(curve.seconds)}</span>
			</div>
			<p className={s.left} data-testid="metrics-curve-left">
				<strong>{secondWord(second)}에</strong> {wholePercent(left)} 남음
				{theirs === undefined ? null : (
					<span> 평소 {wholePercent(theirs)}</span>
				)}
			</p>
			{captions ? (
				<p
					className={s.caption}
					title={AS_IT_IS_NOW}
					data-testid="metrics-curve-caption"
				>
					{quote ?? "말이 없는 자리입니다."}
				</p>
			) : null}
			{drops.length ? (
				<>
					<h3 className={s.places}>평소보다 많이 나간 곳</h3>
					{drops.map((drop) => {
						const words = dropWords(drop);
						return (
							<button
								key={drop.from}
								type="button"
								className={s.place}
								aria-pressed={second === drop.from}
								data-testid={`metrics-drop-${drop.from}`}
								onClick={() => onSecond(drop.from)}
							>
								<span>{words.when}</span>
								<strong>{words.lost}</strong>
								{captions ? (
									<span className={s.said}>
										{captionsBetween(captions, drop.from, drop.to)}
									</span>
								) : null}
							</button>
						);
					})}
				</>
			) : null}
		</section>
	);
}

/** Why the video has no curve, in the curve's place. */
export const NoCurve = ({
	none,
	posts,
}: {
	none: NoCurveReason;
	posts: readonly ChannelMetricVideo[];
}) => (
	<div className={s.none} data-testid="metrics-no-curve">
		{noCurveWords(none, posts).map((words) => (
			<p key={words}>{words}</p>
		))}
	</div>
);
