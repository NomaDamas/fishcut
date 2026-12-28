// The player's line on a phone (#2283, #2520): a range over the video's frames, so a drag, a tap and the arrow keys all land
// on one. The full-screen view and the picture over a conversation draw it, each with its own look.
import type { Fps } from "@fishcut/core/planner";
import { frameAtUs, frameCount, frameStartUs } from "@fishcut/core/planner";
import type { CSSProperties } from "react";
import type { Playback } from "@/features/playback";
import { timecodeOf, useStore } from "@/shared/lib";

export function SeekBar({
	playback,
	fps,
	className,
	testId,
	onSettle,
}: {
	playback: Playback;
	fps: Fps;
	className: string | undefined;
	testId: string;
	/** A finger or the mouse has moved the line and let go. */
	onSettle?(time_us: number): void;
}) {
	const { time_us, duration_us } = useStore(playback.store);
	const last = Math.max(0, frameCount(duration_us, fps) - 1);
	const frame = Math.min(frameAtUs(time_us, fps), last);
	return (
		<input
			type="range"
			className={className}
			aria-label="재생 위치"
			aria-valuetext={timecodeOf(time_us, fps)}
			data-testid={testId}
			min={0}
			max={last}
			step={1}
			value={frame}
			disabled={duration_us <= 0}
			style={
				{
					"--filled": `${last > 0 ? (frame / last) * 100 : 0}%`,
				} as CSSProperties
			}
			onChange={(e) => playback.seek(frameStartUs(Number(e.target.value), fps))}
			onPointerUp={
				onSettle ? () => onSettle(playback.state.time_us) : undefined
			}
		/>
	);
}
