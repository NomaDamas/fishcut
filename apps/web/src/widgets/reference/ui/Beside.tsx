// 같이 보기 (glossary, #2543): the reference's half beside the preview (`BesideReference`, the preview's `beside`) and the
// row under the two (`BesideBar`): the reference's own bar, which moves the reference alone and so sets where the two
// meet, that place in seconds, and which of the two is heard. The play button and the keys are the playbar's: one run
// moves both (features/playback ReferenceView). Nothing here is in the document.
import {
	type Asset,
	referenceNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	type CSSProperties,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type HeardSide,
	type Playback,
	type ReferenceView,
	runTime,
} from "@/features/playback";
import { daemon } from "@/shared/api";
import { formatTime, useStore, useStoreValue } from "@/shared/lib";
import { CloseIcon, LoaderIcon } from "@/shared/ui";
import { rangeFill } from "@/shared/ui/range.ts";
import { noteKind } from "../lib/analysis-view.ts";
import { videoMedia } from "../lib/reference-media.ts";
import s from "./Beside.module.css";

/** Width over height of a reference: its file's own, or a phone's screen until that is known. */
export function referenceRatio(asset: Asset | undefined): number {
	const { width, height } = asset?.props ?? {};
	return typeof width === "number" && typeof height === "number" && height > 0
		? width / height
		: 9 / 16;
}

export function BesideReference({
	projectId,
	asset,
	view,
}: {
	projectId: string;
	asset: Asset;
	view: ReferenceView;
}) {
	const video = useRef<HTMLVideoElement>(null);
	const problem = useStoreValue(view.store, (state) => state.problem);
	const [measured, setMeasured] = useState<number | null>(null);
	const [unread, setUnread] = useState(false);
	const [loading, setLoading] = useState(true);
	useLayoutEffect(() => {
		if (!video.current) return;
		const media = videoMedia(video.current);
		const letGo = view.attach(media);
		return () => {
			letGo();
			media.dispose();
		};
	}, [view]);
	const why = unread
		? "레퍼런스 파일을 열지 못했습니다"
		: problem && `레퍼런스를 재생하지 못했습니다: ${problem}`;
	return (
		<section
			className={s.pane}
			aria-label="레퍼런스"
			data-testid="beside-reference"
			data-reference-id={asset.id}
		>
			<div className={s.head}>
				<b>레퍼런스</b>
				<button
					type="button"
					className={s.close}
					aria-label="레퍼런스 닫기"
					title="레퍼런스 닫기"
					data-testid="beside-close"
					onClick={() => view.close()}
				>
					<CloseIcon />
				</button>
			</div>
			{loading ? (
				<p className={s.problem} role="status" data-testid="beside-loading">
					<LoaderIcon spinning inline size={12} /> 레퍼런스 영상 불러오는 중
				</p>
			) : why ? (
				<p className={s.problem} role="alert" data-testid="beside-problem">
					{why}
				</p>
			) : null}
			<div className={s.area}>
				<video
					ref={video}
					className={s.video}
					style={
						{ "--ratio": measured ?? referenceRatio(asset) } as CSSProperties
					}
					src={daemon.mediaUrl(projectId, asset.id)}
					aria-label={asset.name ?? "레퍼런스"}
					muted
					playsInline
					preload="auto"
					data-testid="beside-video"
					onLoadStart={() => {
						setLoading(true);
						setUnread(false);
					}}
					onLoadedMetadata={(e) => {
						const { videoWidth, videoHeight, duration } = e.currentTarget;
						if (videoHeight > 0) setMeasured(videoWidth / videoHeight);
						if (Number.isFinite(duration)) view.setLength(duration * 1e6);
						setUnread(false);
						setLoading(false);
					}}
					onLoadedData={() => setLoading(false)}
					onCanPlay={() => setLoading(false)}
					onPlaying={() => setLoading(false)}
					onWaiting={() => setLoading(true)}
					onStalled={() => setLoading(true)}
					onError={() => {
						setLoading(false);
						setUnread(true);
					}}
				/>
			</div>
		</section>
	);
}

/** One step of the bar: a frame at 30 fps. */
const STEP_US = 1e6 / 30;

/** Where the two meet, in words: "레퍼런스가 4.0초 앞서 감". */
export function offsetLabel(offset_us: number): string {
	const seconds = Math.abs(offset_us) / 1e6;
	return seconds < 0.05
		? "처음끼리 맞춰져 있음"
		: `레퍼런스가 ${seconds.toFixed(1)}초 ${offset_us > 0 ? "앞서" : "늦게"} 감`;
}

const SIDES: readonly [HeardSide, string][] = [
	["mine", "내 영상 소리"],
	["reference", "레퍼런스 소리"],
];

export function BesideBar({
	doc,
	playback,
	view,
}: {
	doc: VideoDocument;
	playback: Playback;
	view: ReferenceView;
}) {
	const { reference_id, length_us, offset_us, sound } = useStore(view.store);
	const run_us = useStoreValue(playback.store, runTime);
	const cuts = useMemo(
		() =>
			reference_id === null
				? []
				: referenceNotes(doc, reference_id)
						.filter((n) => noteKind(n) === "편집점")
						.map((n) => n.at_us),
		[doc, reference_id],
	);
	const time_us = Math.max(0, Math.min(run_us + offset_us, length_us));
	const last = Math.max(0, Math.round(length_us / STEP_US));
	const step = Math.min(last, Math.round(time_us / STEP_US));
	return (
		<section
			className={s.row}
			aria-label="같이 보기"
			data-testid="beside-bar"
			data-time-us={time_us}
			data-offset-us={offset_us}
		>
			<div className={s.line}>
				<span>레퍼런스</span>
				<span className="insp-range-wrap">
					<input
						type="range"
						className="insp-range"
						aria-label="레퍼런스 시각"
						aria-valuetext={formatTime(time_us)}
						data-testid="beside-seek"
						min={0}
						max={last}
						step={1}
						value={step}
						disabled={last === 0}
						style={rangeFill(step, 0, last)}
						onChange={(e) => view.move(e.target.valueAsNumber * STEP_US)}
					/>
					{/* the reference's 편집점, where its analysis measured them */}
					{cuts.map((at) => (
						<i
							key={at}
							className="insp-range-tick"
							style={rangeFill(at, 0, length_us)}
						/>
					))}
				</span>
				<span className="mono" data-testid="beside-time">
					{formatTime(time_us)}
					<span className="dim"> / {formatTime(length_us)}</span>
				</span>
			</div>
			<div className={s.line}>
				<span data-testid="beside-offset">{offsetLabel(offset_us)}</span>
				{offset_us !== 0 ? (
					<button
						type="button"
						className={s.align}
						data-testid="beside-align"
						onClick={() => view.align()}
					>
						처음끼리 맞추기
					</button>
				) : null}
				<fieldset className={s.sound} aria-label="들리는 소리">
					{SIDES.map(([side, label]) => (
						<button
							key={side}
							type="button"
							aria-pressed={sound === side}
							data-testid={`beside-sound-${side}`}
							onClick={() => view.listen(side)}
						>
							{label}
						</button>
					))}
				</fieldset>
			</div>
		</section>
	);
}
