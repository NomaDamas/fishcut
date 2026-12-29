// 같이 보기 (glossary, #2543, #2991): the references beside the preview (`BesideReferences`, the preview's `beside`) and
// the line over the video next to them (`BesideVideoHead`). Each reference has its name, whether it is the one heard and
// its 빼기 over its picture, and under it its own bar: the bar moves that reference alone and so sets where it and the
// video meet. The play button and the keys are the playbar's: one run moves all (features/playback ReferenceView). How
// they share the room is pages/editor/lib/panes.ts `besideLayout`. Nothing here is in the document.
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
	type Playback,
	placedReference,
	type ReferenceView,
	runTime,
} from "@/features/playback";
import { daemon } from "@/shared/api";
import { formatTime, useStoreValue } from "@/shared/lib";
import {
	CloseIcon,
	LoaderIcon,
	ResetIcon,
	VolumeIcon,
	VolumeOffIcon,
} from "@/shared/ui";
import { rangeFill } from "@/shared/ui/range.ts";
import { noteKind } from "../lib/analysis-view.ts";
import { videoMedia } from "../lib/reference-media.ts";
import s from "./Beside.module.css";

/** Width over height of a reference: its file's own, or a phone's screen until that is known. */
export function referenceRatio(asset: Asset): number {
	const { width, height } = asset.props;
	return typeof width === "number" && typeof height === "number" && height > 0
		? width / height
		: 9 / 16;
}

const nameOf = (asset: Asset) => asset.name ?? "레퍼런스";

/** The references beside the preview, in the order they were put there. */
export function BesideReferences({
	projectId,
	doc,
	references,
	playback,
	view,
}: {
	projectId: string;
	doc: VideoDocument;
	references: readonly Asset[];
	playback: Playback;
	view: ReferenceView;
}) {
	return (
		<div className={s.references}>
			{references.map((asset) => (
				<BesideReference
					key={asset.id}
					projectId={projectId}
					doc={doc}
					asset={asset}
					playback={playback}
					view={view}
				/>
			))}
		</div>
	);
}

/** The line over the video, once something stands beside it. */
export function BesideVideoHead({ view }: { view: ReferenceView }) {
	return (
		<div className={s.head}>
			<b>내 영상</b>
			<Heard view={view} id={null} name="내 영상" />
		</div>
	);
}

/** The speaker over a picture: which one of them all is heard. */
function Heard({
	view,
	id,
	name,
}: {
	view: ReferenceView;
	id: string | null;
	name: string;
}) {
	const heard = useStoreValue(view.store, (state) => state.heard_id === id);
	const label = heard ? `${name} 소리가 들리는 중` : `${name} 소리 듣기`;
	return (
		<button
			type="button"
			className={s.tool}
			aria-pressed={heard}
			aria-label={label}
			title={label}
			data-testid={id === null ? "beside-sound-mine" : "beside-sound"}
			onClick={() => view.listen(id)}
		>
			{heard ? <VolumeIcon /> : <VolumeOffIcon />}
		</button>
	);
}

function BesideReference({
	projectId,
	doc,
	asset,
	playback,
	view,
}: {
	projectId: string;
	doc: VideoDocument;
	asset: Asset;
	playback: Playback;
	view: ReferenceView;
}) {
	const { id } = asset;
	const name = nameOf(asset);
	const video = useRef<HTMLVideoElement>(null);
	const problem = useStoreValue(
		view.store,
		(state) => placedReference(state, id).problem,
	);
	const chosen = useStoreValue(view.store, (state) => state.chosen_id === id);
	const [measured, setMeasured] = useState<number | null>(null);
	const [unread, setUnread] = useState(false);
	const [loading, setLoading] = useState(true);
	useLayoutEffect(() => {
		if (!video.current) return;
		const media = videoMedia(video.current);
		const letGo = view.attach(id, media);
		return () => {
			letGo();
			media.dispose();
		};
	}, [view, id]);
	const why = unread
		? "레퍼런스 파일을 열지 못했습니다"
		: problem && `레퍼런스를 재생하지 못했습니다: ${problem}`;
	return (
		<section
			className={s.pane}
			aria-label={`레퍼런스 ${name}`}
			data-testid="beside-reference"
			data-reference-id={id}
			data-chosen={chosen ? "" : undefined}
		>
			<div className={s.head}>
				<b title={name}>{name}</b>
				<Heard view={view} id={id} name={name} />
				<button
					type="button"
					className={s.tool}
					aria-label={`${name} 빼기`}
					title="빼기"
					data-testid="beside-close"
					onClick={() => view.close(id)}
				>
					<CloseIcon />
				</button>
			</div>
			<div
				className={s.picture}
				style={
					{ "--ratio": measured ?? referenceRatio(asset) } as CSSProperties
				}
				data-blank={loading || unread ? "" : undefined}
			>
				<button
					type="button"
					aria-pressed={chosen}
					aria-label={`${name} 고르기`}
					data-testid="beside-choose"
					onClick={() => view.choose(id)}
				>
					<video
						ref={video}
						src={daemon.mediaUrl(projectId, id)}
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
							if (Number.isFinite(duration)) view.setLength(id, duration * 1e6);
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
				</button>
				{loading ? (
					<p className={s.status} role="status" data-testid="beside-loading">
						<LoaderIcon spinning inline size={12} /> 불러오는 중
					</p>
				) : why ? (
					<p className={s.status} role="alert" data-testid="beside-problem">
						{why}
					</p>
				) : null}
			</div>
			<ReferenceBar
				doc={doc}
				reference={asset}
				playback={playback}
				view={view}
			/>
		</section>
	);
}

/** One step of the bar: a frame at 30 fps. */
const STEP_US = 1e6 / 30;

/** How far a reference is from the video where they meet: "1.5초 앞" when it is later in itself. Nothing when together. */
export function offsetLabel(offset_us: number): string {
	const seconds = Math.abs(offset_us) / 1e6;
	return seconds < 0.05
		? ""
		: `${seconds.toFixed(1)}초 ${offset_us > 0 ? "앞" : "뒤"}`;
}

/** The bar and the time under a reference's picture. */
function ReferenceBar({
	doc,
	reference,
	playback,
	view,
}: {
	doc: VideoDocument;
	reference: Asset;
	playback: Playback;
	view: ReferenceView;
}) {
	const { id } = reference;
	const name = nameOf(reference);
	const { length_us, offset_us } = useStoreValue(view.store, (state) =>
		placedReference(state, id),
	);
	const run_us = useStoreValue(playback.store, runTime);
	const cuts = useMemo(
		() =>
			referenceNotes(doc, id)
				.filter((n) => noteKind(n) === "편집점")
				.map((n) => n.at_us),
		[doc, id],
	);
	const time_us = Math.max(0, Math.min(run_us + offset_us, length_us));
	const last = Math.max(0, Math.round(length_us / STEP_US));
	const step = Math.min(last, Math.round(time_us / STEP_US));
	const apart = offsetLabel(offset_us);
	return (
		<div
			className={s.foot}
			data-testid="beside-bar"
			data-time-us={time_us}
			data-offset-us={offset_us}
		>
			<span className="insp-range-wrap">
				<input
					type="range"
					className="insp-range"
					aria-label={`${name} 시각`}
					aria-valuetext={formatTime(time_us)}
					data-testid="beside-seek"
					min={0}
					max={last}
					step={1}
					value={step}
					disabled={last === 0}
					style={rangeFill(step, 0, last)}
					onChange={(e) => view.move(id, e.target.valueAsNumber * STEP_US)}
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
			<div className={s.line}>
				<span
					className="mono"
					title={`전체 ${formatTime(length_us)}`}
					data-testid="beside-time"
				>
					{formatTime(time_us)}
				</span>
				<span
					className={s.apart}
					title={apart && `내 영상보다 ${apart}`}
					data-testid="beside-offset"
				>
					{apart}
				</span>
				{offset_us !== 0 ? (
					<button
						type="button"
						className={s.align}
						aria-label={`${name} 처음끼리 맞추기`}
						title="처음끼리 맞추기"
						data-testid="beside-align"
						onClick={() => view.align(id)}
					>
						<ResetIcon size={12} />
					</button>
				) : null}
			</div>
		</div>
	);
}
