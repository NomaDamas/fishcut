// The 레퍼런스 panel of the left rail (#904, glossary 레퍼런스): videos put into the project to be analysed, never
// placed on a track and never in the export. Since #2198 (시안 A, "한 화면 한 일") the panel lists the references,
// plays the chosen one in its own small player (the canvas keeps playing the timeline), opens the 분석 작업면 ("분석
// 열기", ReferenceAnalysis) and keeps 구간 비교; analysing, 소리 분리 and writing notes happen on the 분석 작업면 only.
// The notes of the chosen reference are listed in time order with their 노트 종류; pressing a note's time seeks this
// player to it, the trash deletes it. 구간 비교 puts a span note's range next to the same length of the timeline: this
// panel's player and the canvas preview play the two ranges together (lib/span-play.ts), with the hypothesis shown.
// All of it is the same document data the CLI reads with `notes --reference <id>` and `reference compare <note>`. A
// link can be downloaded into the project as a reference (ReferenceDownload, with the rights notice) and the source
// facts it kept are shown under the player (ReferenceSource). The panel lists no models: the editor opens without
// asking the daemon for any (the 분석 작업면 lists them when it first opens). 레퍼런스 찾기's 가져가 분석 asks for the
// 분석 작업면 of the reference it brought (`openAnalysisOf`, shared/lib/editor-panel-ask.ts).
import {
	type Asset,
	isSpanNote,
	type Note,
	referenceAssets,
	referenceNotes,
	spanCompare,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	type SyntheticEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { addReference, type DocumentEditor, deleteNote } from "@/features/edit";
import type { Playback, ReferenceView } from "@/features/playback";
import { daemon } from "@/shared/api";
import {
	errorMessage,
	formatTime,
	useStore,
	useStoreValue,
} from "@/shared/lib";
import {
	Button,
	LoaderIcon,
	MediaIcon,
	PauseIcon,
	PlayIcon,
	TrashIcon,
} from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import {
	lengthOf,
	noteKind,
	noteTime,
	pauseAll,
	sourceSeconds,
	spanText,
} from "../lib/analysis-view.ts";
import { SpanPlay, videoMedia } from "../lib/span-play.ts";
import { ReferenceAnalysis } from "./ReferenceAnalysis.tsx";
import { ReferenceDownload } from "./ReferenceDownload";
import { ReferenceSource } from "./ReferenceSource";

export interface ReferencesProps {
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	/** The timeline's playhead: 구간 비교 plays the timeline side with it (the canvas preview follows). */
	playback: Playback;
	/** 같이 보기 (#2543): puts the chosen reference beside the preview. */
	together: ReferenceView;
	/** A reference whose 분석 작업면 opens as soon as it is in the document (레퍼런스 찾기's 가져가 분석, #2198). */
	openAnalysisOf?: string;
}

/** Seconds typed in a field as whole µs, or undefined when the field does not hold a number >= 0. */
function fieldUs(value: string): number | undefined {
	if (value.trim() === "") return undefined;
	const s = Number(value);
	return Number.isFinite(s) && s >= 0 ? Math.round(s * 1e6) : undefined;
}

export function References({
	projectId,
	doc,
	editor,
	playback,
	together,
	openAnalysisOf,
}: ReferencesProps) {
	const refs = useMemo(() => referenceAssets(doc), [doc]);
	const [picked, setPicked] = useState<string | null>(null);
	const current = refs.find((m) => m.id === picked) ?? refs[0];
	const notes = useMemo(
		() => (current ? referenceNotes(doc, current.id) : []),
		[doc, current],
	);
	const [timeUs, setTimeUs] = useState(0);
	const [adding, setAdding] = useState<string | null>(null);
	const fileRef = useRef<HTMLInputElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const videoRef = useRef<HTMLVideoElement>(null);
	const [comparing, setComparing] = useState<string | null>(null);
	const [compareAt, setCompareAt] = useState("");
	const [comparePlaying, setComparePlaying] = useState(false);
	const [compareError, setCompareError] = useState<string | null>(null);
	const [videoLoading, setVideoLoading] = useState(true);
	const [videoError, setVideoError] = useState(false);
	const spanPlay = useRef<SpanPlay | null>(null);
	const [analysisId, setAnalysisId] = useState<string | null>(null);
	const [analysisOpen, setAnalysisOpen] = useState(false);

	const openAnalysis = (id: string) => {
		spanPlay.current?.stop();
		setComparing(null);
		pauseAll(panelRef.current);
		playback.pause();
		playback.scrub(null);
		setPicked(id);
		setAnalysisId(id);
		setAnalysisOpen(true);
	};
	const openRef = useRef(openAnalysis);
	openRef.current = openAnalysis;

	// 가져가 분석's reference: its 분석 작업면 opens once, when the reference is in the document
	const [asked, setAsked] = useState(openAnalysisOf);
	useEffect(() => {
		if (!asked || !refs.some((m) => m.id === asked)) return;
		setAsked(undefined);
		openRef.current(asked);
	}, [asked, refs]);

	// another reference starts its player at 0 and closes the compare (reset while rendering, React's pattern for
	// state that follows a prop)
	const [shownId, setShownId] = useState(current?.id);
	if (shownId !== current?.id) {
		setShownId(current?.id);
		setTimeUs(0);
		setComparing(null);
		setVideoLoading(true);
		setVideoError(false);
	}

	// the span compare: its ranges come from the document (spanCompare, one rule with the CLI); a deleted note or a
	// note that stopped being a span closes it
	const compareStart = fieldUs(compareAt);
	const compare = useMemo(() => {
		if (!comparing) return undefined;
		const c = spanCompare(doc, comparing, compareStart);
		return c.ok ? c : undefined;
	}, [doc, comparing, compareStart]);
	// (a start field that does not hold seconds compares from the span's own start and shows an error below)
	if (comparing && !compare) setComparing(null);

	// the compare player lives as long as this reference's player; another reference or leaving the panel stops it
	const playerId = current?.id;
	useEffect(() => {
		if (!playerId) return;
		return () => {
			spanPlay.current?.stop();
			spanPlay.current?.dispose();
			spanPlay.current = null;
			setComparePlaying(false);
		};
	}, [playerId]);

	const add = async (files: FileList | null) => {
		const file = files?.[0];
		if (!file) return;
		setAdding(null);
		try {
			const media = await daemon.importMedia(projectId, file, "reference");
			const { commands, referenceId } = addReference(media);
			const r = await editor.apply(commands, "레퍼런스 넣기");
			if (r) setPicked(referenceId);
		} catch (e) {
			setAdding(errorMessage(e));
		}
	};

	const follow = (e: SyntheticEvent<HTMLVideoElement>) =>
		setTimeUs(Math.round(e.currentTarget.currentTime * 1e6));

	const seek = (at: number) => {
		const video = videoRef.current;
		if (!video) return;
		video.pause();
		video.currentTime = at / 1e6;
		setTimeUs(at);
	};

	const openCompare = (n: Note) => {
		spanPlay.current?.stop();
		setCompareError(null);
		setCompareAt(sourceSeconds(n.at_us));
		setComparing(n.id);
	};

	const closeCompare = () => {
		spanPlay.current?.stop();
		setComparing(null);
	};

	const playCompare = async () => {
		const video = videoRef.current;
		if (!compare || !video) return;
		if (!spanPlay.current) {
			const p = new SpanPlay(videoMedia(video), playback);
			p.subscribe(setComparePlaying);
			spanPlay.current = p;
		}
		if (spanPlay.current.playing) return spanPlay.current.stop();
		setCompareError(null);
		// the panel's own player is this one's clock and its sound; the pair has another
		together.close();
		try {
			await spanPlay.current.start({
				referenceStartUs: compare.reference.start_us,
				referenceEndUs: compare.reference.end_us,
				timelineStartUs: compare.timeline.start_us,
			});
		} catch (e) {
			setCompareError(`재생하지 못했습니다: ${errorMessage(e)}`);
		}
	};

	return (
		<section
			ref={panelRef}
			className="reference-panel"
			aria-label="레퍼런스"
			data-testid="references"
		>
			{analysisId ? (
				<ReferenceAnalysis
					projectId={projectId}
					doc={doc}
					editor={editor}
					referenceId={analysisId}
					open={analysisOpen}
					onClose={(id) => {
						setPicked(id);
						setAnalysisId(id);
						setAnalysisOpen(false);
					}}
				/>
			) : null}
			<header className="studio-layers-head">
				<b>레퍼런스</b>
				<small>분석할 영상 / 내보내기에 들어가지 않음</small>
			</header>
			<div className="reference-add">
				<FileInput
					ref={fileRef}
					accept="video/*"
					data-testid="reference-file"
					onFiles={add}
				/>
				<button
					type="button"
					data-testid="reference-add"
					onClick={() => fileRef.current?.click()}
				>
					<MediaIcon />
					레퍼런스 넣기
				</button>
				{adding ? (
					<small className="reference-error" role="alert">
						{adding}
					</small>
				) : null}
			</div>
			<ReferenceDownload projectId={projectId} onAdded={setPicked} />
			{refs.length === 0 ? (
				<p className="review-empty dim">레퍼런스가 없습니다</p>
			) : (
				<>
					<ul className="reference-list" aria-label="레퍼런스 목록">
						{refs.map((m) => {
							const length = lengthOf(m);
							return (
								<li key={m.id}>
									<button
										type="button"
										aria-pressed={m.id === current?.id}
										data-testid={`reference-${m.id}`}
										onClick={() => setPicked(m.id)}
									>
										<span>{m.name ?? m.id}</span>
										<small className="mono">
											{length === undefined ? "" : formatTime(length)}
										</small>
									</button>
								</li>
							);
						})}
					</ul>
					{current ? (
						<>
							<PlayTogether
								reference={current}
								playback={playback}
								together={together}
								onPlay={() => {
									// its clock would hold the timeline back
									spanPlay.current?.stop();
									pauseAll(panelRef.current);
								}}
							/>
							<Button
								className="reference-open-analysis"
								data-testid="reference-open-analysis"
								onClick={() => openAnalysis(current.id)}
							>
								분석 열기
							</Button>
							{/* biome-ignore lint/a11y/useMediaCaption: a reference is someone else's video kept for analysis; its 전사 is listed below as notes */}
							<video
								key={current.id}
								ref={videoRef}
								className="reference-video"
								data-testid="reference-video"
								data-reference-id={current.id}
								data-time-us={timeUs}
								src={daemon.mediaUrl(projectId, current.id)}
								controls
								playsInline
								preload="auto"
								onLoadStart={() => {
									setVideoLoading(true);
									setVideoError(false);
								}}
								onLoadedData={() => setVideoLoading(false)}
								onCanPlay={() => setVideoLoading(false)}
								onPlaying={() => setVideoLoading(false)}
								onWaiting={() => setVideoLoading(true)}
								onStalled={() => setVideoLoading(true)}
								onError={() => {
									setVideoLoading(false);
									setVideoError(true);
								}}
								onTimeUpdate={follow}
								onSeeked={follow}
							/>
							{videoLoading ? (
								<small
									className="reference-video-status"
									role="status"
									data-testid="reference-video-loading"
								>
									<LoaderIcon spinning inline size={12} /> 레퍼런스 영상
									불러오는 중
								</small>
							) : videoError ? (
								<small
									className="reference-error"
									role="alert"
									data-testid="reference-video-error"
								>
									레퍼런스 영상을 불러오지 못했습니다
								</small>
							) : null}
							<ReferenceSource asset={current} />
							{comparing ? (
								<section
									className="span-compare"
									aria-label="구간 비교"
									data-testid="span-compare"
									data-note-id={comparing}
									data-playing={comparePlaying ? "1" : undefined}
								>
									<header className="studio-layers-head">
										<b>구간 비교</b>
										<button
											type="button"
											className="span-compare-close"
											data-testid="span-compare-close"
											onClick={closeCompare}
										>
											닫기
										</button>
									</header>
									<p
										className="span-compare-hypothesis"
										data-testid="span-compare-hypothesis"
									>
										{compare?.note.text}
									</p>
									<dl className="span-compare-ranges">
										<dt className="span-compare-label">
											레퍼런스 (위 플레이어)
										</dt>
										<dd
											className="span-compare-field mono"
											data-testid="span-compare-reference-range"
										>
											{compare
												? spanText(
														compare.reference.start_us,
														compare.reference.end_us,
													)
												: ""}
										</dd>
										<dt className="span-compare-label">
											<label htmlFor="span-compare-at">
												내 타임라인 (미리보기) 시작, 초
											</label>
										</dt>
										<dd className="span-compare-field">
											<input
												id="span-compare-at"
												type="number"
												min={0}
												step={0.1}
												data-testid="span-compare-at"
												value={compareAt}
												disabled={comparePlaying}
												onChange={(e) => setCompareAt(e.currentTarget.value)}
											/>
											<span
												className="mono"
												data-testid="span-compare-timeline-range"
											>
												{compare
													? spanText(
															compare.timeline.start_us,
															compare.timeline.end_us,
														)
													: ""}
											</span>
										</dd>
									</dl>
									{compare &&
									compare.timeline.end_us > compare.timeline.length_us ? (
										<small className="dim" data-testid="span-compare-past-end">
											타임라인은 {formatTime(compare.timeline.length_us)}에서
											끝납니다
										</small>
									) : null}
									<small className="dim" data-testid="span-compare-summary">
										구간 안: 레퍼런스 노트{" "}
										{compare?.reference.notes.length ?? 0}개 / 내 대본 줄{" "}
										{compare?.timeline.lines.length ?? 0}개, 조각{" "}
										{compare?.timeline.segments.length ?? 0}개, 노트{" "}
										{compare?.timeline.notes.length ?? 0}개
									</small>
									<button
										type="button"
										className="span-compare-play"
										data-testid="span-compare-play"
										disabled={!compare}
										onClick={() => void playCompare()}
									>
										{comparePlaying ? "멈춤" : "같이 재생"}
									</button>
									{compareError ||
									(compareAt.trim() !== "" && compareStart === undefined) ? (
										<small className="reference-error" role="alert">
											{compareError ?? "시작은 0 이상의 초로 적습니다"}
										</small>
									) : null}
								</section>
							) : null}
							<header className="studio-layers-head">
								<b>노트</b>
								<small data-testid="reference-note-count">
									{notes.length}개 / 레퍼런스 시각
								</small>
							</header>
							<ul
								className="review-notes"
								data-testid="reference-notes"
								aria-label="레퍼런스 노트"
							>
								{notes.map((n: Note) => (
									<li
										key={n.id}
										className={`review-note is-${n.status}${isSpanNote(n) ? " is-span" : ""}`}
										data-testid={`reference-note-${n.id}`}
										data-at-us={n.at_us}
										data-end-us={n.end_us}
										data-author={n.author}
									>
										<button
											type="button"
											className="review-note-time mono"
											aria-label={`레퍼런스 ${formatTime(n.at_us)}로 이동`}
											data-testid={`reference-note-seek-${n.id}`}
											onClick={() => seek(n.at_us)}
										>
											{noteTime(n)}
										</button>
										<span className="review-note-body">
											<span className="review-note-text">{n.text}</span>
											<small className="dim">
												{isSpanNote(n) ? "구간 노트 / " : ""}
												{noteKind(n)}
											</small>
											{isSpanNote(n) ? (
												<span className="reference-note-tools">
													<button
														type="button"
														data-testid={`reference-note-compare-${n.id}`}
														aria-pressed={comparing === n.id}
														onClick={() => openCompare(n)}
													>
														구간 비교
													</button>
												</span>
											) : null}
										</span>
										<button
											type="button"
											className="studio-layer-flag"
											aria-label="노트 지우기"
											title="노트 지우기"
											onClick={() =>
												void editor.apply(deleteNote(n.id), "노트 지우기")
											}
										>
											<TrashIcon />
										</button>
									</li>
								))}
							</ul>
						</>
					) : null}
				</>
			)}
		</section>
	);
}

/** 「같이 재생」: the chosen reference beside the preview, and the two play as one; pressed again both stop. */
function PlayTogether({
	reference,
	playback,
	together,
	onPlay,
}: {
	reference: Asset;
	playback: Playback;
	together: ReferenceView;
	onPlay(): void;
}) {
	const open = useStore(together.store).reference_id === reference.id;
	const running = useStoreValue(
		playback.store,
		(s) => s.playing || s.preparing,
	);
	return (
		<Button
			className="reference-open-analysis"
			variant="primary"
			data-testid="reference-play-together"
			onClick={() => {
				if (open) return playback.toggle();
				onPlay();
				playback.pause();
				together.open(reference.id, lengthOf(reference) ?? 0);
				playback.play();
			}}
		>
			{open && running ? <PauseIcon /> : <PlayIcon />}
			{open && running ? "멈춤" : "같이 재생"}
		</Button>
	);
}
