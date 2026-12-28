// The playbar under the preview: back to the start, a frame back, the 음량 막대 (CapCut식 level meter: the sound
// playing now, one bar per channel), play / pause (the glyph alone, no disc: CapCut식, #1730), a frame forward, and
// the 시간 표시 of the playhead and of the whole video (CapCut식 hh:mm:ss:ff). At the right end, 전체 화면 (#1639): the
// preview on the whole screen, which the same key does (⇧⌘F, Ctrl+Shift+F); PreviewFullscreen does the rest and hides
// this bar behind it.
import type { Fps } from "@fishcut/core/planner";
import { frameAtUs, frameStartUs } from "@fishcut/core/planner";
import type { Playback, PreviewFullscreen } from "@/features/playback";
import { durationTimecode, isMac, timecodeOf, useStore } from "@/shared/lib";
import {
	FullscreenIcon,
	LoaderIcon,
	NextIcon,
	PauseIcon,
	PlayIcon,
	PrevIcon,
	Toolbar,
	ToStartIcon,
} from "@/shared/ui";
import { meterFill } from "../lib/meter.ts";
import styles from "./Transport.module.css";

export interface TransportProps {
	playback: Playback;
	fps: Fps;
	fullscreen: PreviewFullscreen;
}

/** 음량 막대: two bars (left, right) beside the play button, moving while the sound plays. */
function LevelMeter({ playback }: { playback: Playback }) {
	const { l, r } = useStore(playback.levels);
	return (
		<span
			className="playbar-meter"
			// a picture of the sound for the eye; it says nothing a screen reader needs while the sound plays
			aria-hidden="true"
			title="음량 막대"
			data-testid="level-meter"
			data-level-l={l.toFixed(4)}
			data-level-r={r.toFixed(4)}
		>
			{[l, r].map((v, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: one bar per channel, fixed order
				<span key={i} className="playbar-meter-bar">
					<span style={{ transform: `scaleY(${meterFill(v)})` }} />
				</span>
			))}
		</span>
	);
}

export function Transport({ playback, fps, fullscreen }: TransportProps) {
	const { playing, preparing, time_us, duration_us, end_us } = useStore(
		playback.store,
	);
	const canFullscreen = useStore(fullscreen.available);
	const frame = frameAtUs(time_us, fps);
	const step = (by: number) =>
		playback.seek(frameStartUs(Math.max(0, frame + by), fps));
	return (
		<Toolbar className="playbar" ariaLabel="재생">
			<button
				type="button"
				className="playbar-step"
				aria-label="처음으로"
				title="처음으로"
				data-testid="to-start"
				onClick={() => playback.seek(0)}
			>
				<ToStartIcon />
			</button>
			<button
				type="button"
				className="playbar-step"
				aria-label="한 프레임 뒤로"
				title="한 프레임 뒤로"
				onClick={() => step(-1)}
			>
				<PrevIcon />
			</button>
			<LevelMeter playback={playback} />
			<button
				type="button"
				className="playbar-play"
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
				data-testid="play-toggle"
				data-playing={playing ? "1" : "0"}
				data-preparing={preparing ? "1" : "0"}
				disabled={end_us <= 0}
				onClick={() => playback.toggle()}
			>
				{preparing ? (
					<LoaderIcon spinning />
				) : playing ? (
					<PauseIcon />
				) : (
					<PlayIcon />
				)}
			</button>
			<button
				type="button"
				className="playbar-step"
				aria-label="한 프레임 앞으로"
				title="한 프레임 앞으로"
				onClick={() => step(1)}
			>
				<NextIcon />
			</button>
			<span className={styles.tail}>
				<span
					className="playbar-time mono"
					data-testid="timecode"
					data-time-us={time_us}
				>
					{timecodeOf(time_us, fps)}
					<span className="dim"> / {durationTimecode(duration_us, fps)}</span>
				</span>
				<button
					type="button"
					className={`playbar-step ${styles.fullscreen}`}
					aria-label="전체 화면"
					title={`전체 화면 (${isMac() ? "⇧⌘F" : "Ctrl+Shift+F"})`}
					data-testid="preview-fullscreen"
					disabled={!canFullscreen}
					onClick={() => void fullscreen.toggle()}
				>
					<FullscreenIcon />
				</button>
			</span>
		</Toolbar>
	);
}
