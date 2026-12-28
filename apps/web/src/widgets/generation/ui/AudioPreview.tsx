import { useEffect, useRef, useState } from "react";
import { mediaFailure, playFailure } from "@/shared/lib";
import { LoaderIcon, PauseIcon, PlayIcon } from "@/shared/ui";

export function audioTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "--";
	if (seconds < 60) return `${seconds.toFixed(1)}초`;
	return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
/** Compact player keeps real media lifecycle separate from generation completion. */
export function AudioPreview({
	src,
	durationUs,
	onPlay,
}: {
	src: string;
	durationUs?: number;
	onPlay?(): void;
}) {
	const audio = useRef<HTMLAudioElement>(null);
	const revision = useRef(0);
	const [duration, setDuration] = useState(0);
	const [time, setTime] = useState(0);
	const [playing, setPlaying] = useState(false);
	const [ready, setReady] = useState(false);
	const [buffering, setBuffering] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		void src;
		revision.current++;
		setDuration(0);
		setTime(0);
		setPlaying(false);
		setReady(false);
		setBuffering(false);
		setError(null);
		const element = audio.current;
		const observer = new IntersectionObserver((entries) => {
			if (entries.some((entry) => !entry.isIntersecting)) element?.pause();
		});
		if (element?.parentElement) observer.observe(element.parentElement);
		return () => {
			observer.disconnect();
			revision.current++;
			element?.pause();
		};
	}, [src]);
	const fallback = (durationUs ?? 0) / 1e6;
	const length =
		duration > 0
			? duration
			: Number.isFinite(fallback) && fallback > 0
				? fallback
				: 0;
	const toggle = async () => {
		const element = audio.current;
		if (!element) return;
		if (!element.paused || buffering) {
			element.pause();
			setBuffering(false);
			return;
		}
		const mine = revision.current;
		setBuffering(true);
		try {
			await element.play();
			if (mine === revision.current) setError(null);
		} catch (e) {
			if (mine === revision.current) {
				setPlaying(false);
				setBuffering(false);
				setError(playFailure(e));
			}
		}
	};
	return (
		<div
			className="generation-audio"
			data-testid="generation-audio-preview"
			data-ready={ready}
			data-playing={playing}
			data-buffering={buffering}
			aria-busy={!ready || buffering}
		>
			{/* biome-ignore lint/a11y/useMediaCaption: Generated speech text stays in the reading field; no caption file exists. */}
			<audio
				ref={audio}
				src={src}
				preload="metadata"
				onLoadedMetadata={(e) => {
					setReady(true);
					const value = e.currentTarget.duration;
					if (Number.isFinite(value) && value > 0) setDuration(value);
				}}
				onCanPlay={() => {
					setReady(true);
					setBuffering(false);
					setError(null);
				}}
				onPlaying={() => {
					setReady(true);
					setBuffering(false);
				}}
				onWaiting={() => setBuffering(true)}
				onStalled={() => setBuffering(true)}
				onDurationChange={(e) => {
					const value = e.currentTarget.duration;
					if (Number.isFinite(value) && value > 0) setDuration(value);
				}}
				onPlay={() => {
					onPlay?.();
					setPlaying(true);
				}}
				onPause={() => {
					setPlaying(false);
					setBuffering(false);
				}}
				onEnded={() => {
					setPlaying(false);
					setBuffering(false);
					setTime(0);
				}}
				onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
				onError={(e) => {
					setReady(false);
					setPlaying(false);
					setBuffering(false);
					setError(mediaFailure(e.currentTarget.error));
				}}
			/>
			<button
				type="button"
				className="generation-audio-play"
				aria-label={
					buffering
						? "미리듣기 불러오는 중"
						: playing
							? "미리듣기 일시 정지"
							: "미리듣기 재생"
				}
				disabled={!ready || !!error}
				onClick={() => void toggle()}
			>
				{buffering ? (
					<LoaderIcon spinning size={14} />
				) : playing ? (
					<PauseIcon size={14} />
				) : (
					<PlayIcon size={14} />
				)}
			</button>
			<div className="generation-audio-track">
				<input
					aria-label="미리듣기 재생 위치"
					type="range"
					min={0}
					max={length || 1}
					step={0.01}
					value={Math.min(time, length || 1)}
					disabled={!ready || !!error || length <= 0}
					onChange={(e) => {
						const value = Number(e.target.value);
						if (audio.current) audio.current.currentTime = value;
						setTime(value);
					}}
				/>
				<span
					className="dim"
					role={error || !ready || buffering ? "status" : undefined}
				>
					{error || (ready && !buffering) ? null : (
						<>
							<LoaderIcon spinning inline size={12} />{" "}
						</>
					)}
					{error ??
						(!ready
							? "오디오 불러오는 중"
							: buffering
								? "오디오 버퍼링 중"
								: `${audioTime(time)} / ${length > 0 ? audioTime(length) : "--"}`)}
				</span>
			</div>
			{error ? (
				<button
					type="button"
					onClick={() => {
						setError(null);
						audio.current?.load();
					}}
				>
					다시 읽기
				</button>
			) : null}
		</div>
	);
}
