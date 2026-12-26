// The picture over a phone's conversation (#2520): the frame itself is the play button, and one line under it says where the
// player stands and moves it. While the keyboard is up or a person reads what was said before, the picture folds into a
// strip at the top; the same canvas is drawn smaller, so nothing starts over.
import type { Fps } from "@fishcut/core/planner";
import type { CSSProperties, ReactNode } from "react";
import type { Playback, PreviewFullscreen } from "@/features/playback";
import { minuteText, useStore } from "@/shared/lib";
import { FullscreenIcon, LoaderIcon, PlayIcon } from "@/shared/ui";
import { SeekBar } from "@/widgets/preview";
import s from "./PhoneStage.module.css";

export const PHONE_STAGE_ID = "mobile-preview";

export function PhoneStage({
	folded,
	ratio,
	playback,
	fps,
	fullscreen,
	onSettle,
	children,
}: {
	folded: boolean;
	/** The picture's width over its height. */
	ratio: number;
	playback: Playback;
	fps: Fps;
	fullscreen: PreviewFullscreen;
	/** The person let go of the line at this time. */
	onSettle(time_us: number): void;
	/** The preview. */
	children: ReactNode;
}) {
	const { playing, preparing, time_us, duration_us } = useStore(playback.store);
	const canFullscreen = useStore(fullscreen.available);
	return (
		<section
			id={PHONE_STAGE_ID}
			className={s.stage}
			data-folded={folded || undefined}
			style={{ "--picture": ratio } as CSSProperties}
		>
			<div className={s.picture}>
				{children}
				<button
					type="button"
					className={s.play}
					aria-label={
						preparing ? "재생 준비 취소" : playing ? "일시 정지" : "재생"
					}
					data-testid="play-toggle"
					data-playing={playing ? "1" : "0"}
					data-preparing={preparing ? "1" : "0"}
					disabled={duration_us <= 0}
					onClick={() => playback.toggle()}
				>
					{!playing && (
						<span>{preparing ? <LoaderIcon spinning /> : <PlayIcon />}</span>
					)}
				</button>
			</div>
			<div className={s.line}>
				<span data-testid="timecode" data-time-us={time_us}>
					{minuteText(time_us)}
				</span>
				<SeekBar
					playback={playback}
					fps={fps}
					className={s.seek}
					testId="phone-seek"
					onSettle={onSettle}
				/>
				<span>{minuteText(duration_us)}</span>
				<button
					type="button"
					className={s.full}
					aria-label="전체 화면"
					data-testid="preview-fullscreen"
					disabled={!canFullscreen}
					onClick={() => void fullscreen.toggle()}
				>
					<FullscreenIcon />
				</button>
			</div>
		</section>
	);
}
