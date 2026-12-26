// The controls of the full-screen preview (전체 화면 미리보기, #1639): play or pause, the time bar, the 시간 표시 and the
// exit button, in a bar along the bottom that fades after FULLSCREEN_IDLE_MS without activity (PreviewFullscreen.controls
// decides when; `data-shown` says it). Everything is the same Playback the playbar under the preview drives, so the
// playhead, the sound and the keys (Space, ←, →) are the editor's own.
import type { Fps } from "@fishcut/core/planner";
import { frameAtUs, frameCount, frameStartUs } from "@fishcut/core/planner";
import type { CSSProperties } from "react";
import type { Playback, PreviewFullscreen } from "@/features/playback";
import { durationTimecode, timecodeOf, useStore } from "@/shared/lib";
import {
	ExitFullscreenIcon,
	LoaderIcon,
	PauseIcon,
	PlayIcon,
} from "@/shared/ui";
import s from "./FullscreenBar.module.css";

export interface FullscreenBarProps {
	playback: Playback;
	fps: Fps;
	fullscreen: PreviewFullscreen;
	/** A finger or the mouse has moved the time bar and let go. */
	onSettle?(time_us: number): void;
}

/** A keyboard focus (not a click's) inside the bar keeps the controls up: a person tabbing through them is reading them. */
function holdFocus(fullscreen: PreviewFullscreen, on: boolean) {
	return (e: { target: EventTarget }) => {
		const el = e.target as Element;
		if (!on || el.matches(":focus-visible")) fullscreen.hold("focus", on);
	};
}

export function FullscreenBar({
	playback,
	fps,
	fullscreen,
	onSettle,
}: FullscreenBarProps) {
	const { playing, preparing, time_us, duration_us } = useStore(playback.store);
	const shown = useStore(fullscreen.controls);
	// the bar counts frames, so a click lands on a frame's start and an arrow key moves one frame, as the playbar's does
	const last = Math.max(0, frameCount(duration_us, fps) - 1);
	const frame = Math.min(frameAtUs(time_us, fps), last);
	const filled = last > 0 ? (frame / last) * 100 : 0;
	return (
		<div
			className={s.bar}
			role="toolbar"
			aria-label="전체 화면 재생"
			data-testid="fullscreen-bar"
			data-shown={shown ? "1" : "0"}
			onPointerEnter={() => fullscreen.hold("pointer", true)}
			onPointerLeave={() => fullscreen.hold("pointer", false)}
			onFocus={holdFocus(fullscreen, true)}
			onBlur={holdFocus(fullscreen, false)}
		>
			<button
				type="button"
				className={s.button}
				aria-label={
					preparing ? "재생 준비 취소" : playing ? "일시 정지" : "재생"
				}
				title={
					preparing
						? "재생 준비 취소"
						: playing
							? "일시 정지 (Space)"
							: "재생 (Space)"
				}
				data-testid="fullscreen-play"
				data-playing={playing ? "1" : "0"}
				data-preparing={preparing ? "1" : "0"}
				disabled={duration_us <= 0}
				onClick={() => playback.toggle()}
			>
				{playing || preparing ? <PauseIcon /> : <PlayIcon />}
			</button>
			<input
				type="range"
				className={s.seek}
				aria-label="재생 위치"
				aria-valuetext={timecodeOf(time_us, fps)}
				data-testid="fullscreen-seek"
				min={0}
				max={last}
				step={1}
				value={frame}
				disabled={duration_us <= 0}
				style={{ "--filled": `${filled}%` } as CSSProperties}
				onChange={(e) =>
					playback.seek(frameStartUs(Number(e.target.value), fps))
				}
				onPointerUp={
					onSettle ? () => onSettle(playback.state.time_us) : undefined
				}
			/>
			<span
				className={`${s.time} mono`}
				data-testid="fullscreen-time"
				data-time-us={time_us}
			>
				{preparing ? (
					<span role="status">
						<LoaderIcon spinning inline size={12} /> 재생 준비 중…
					</span>
				) : (
					<>
						{timecodeOf(time_us, fps)}
						<span className={s.dim}>
							{" "}
							/ {durationTimecode(duration_us, fps)}
						</span>
					</>
				)}
			</span>
			<button
				type="button"
				className={s.button}
				aria-label="전체 화면 나가기"
				title="전체 화면 나가기 (Esc)"
				data-testid="fullscreen-exit"
				onClick={() => void fullscreen.exit()}
			>
				<ExitFullscreenIcon />
			</button>
		</div>
	);
}
