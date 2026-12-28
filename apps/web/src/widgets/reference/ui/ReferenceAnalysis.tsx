// The source-time analysis workspace (#1210), the one place a reference is analysed (#2198 A1, A4): its head line picks
// the reference, the 분석 모델 and 전사 (remembered per project, lib/analysis-choice.ts) and runs 분석; the left column
// holds the source facts, the rea-video choices, the last summary and 소리 분리; the right column shows the linked
// candidate's 내 메모 (CandidateMemo, X2), the 노트 종류 chips and the note list that follows the player (A2, A3), and
// the range and note form. Native modal keeps production mounted and inert; all writes use the existing reference
// note commands and daemon jobs. Source playback never touches production Playback.
import {
	type Note,
	referenceAssets,
	referenceNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import { CAPABILITIES } from "@fishcut/core/providers/capabilities";
import { useEffect, useRef, useState } from "react";
import {
	addReferenceNote,
	type DocumentEditor,
	deleteNote,
	setNote,
} from "@/features/edit";
import {
	daemon,
	jobProgressText,
	type ModelSummary,
	runJob,
} from "@/shared/api";
import { errorMessage, formatTime, useStore } from "@/shared/lib";
import {
	BackIcon,
	Button,
	Dialog,
	KeyframeIcon,
	LoaderIcon,
	ModelOptions,
} from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import { TaskProviderModels } from "@/shared/ui/ProviderBrowser.tsx";
import { Select } from "@/shared/ui/Select.tsx";
import {
	type AnalysisChoice,
	readAnalysisChoice,
	writeAnalysisChoice,
} from "../lib/analysis-choice.ts";
import {
	annotationLanes,
	currentNote,
	defaultRangeEnd,
	lengthOf,
	NOTE_KIND_KEY,
	type NoteKind,
	noteKind,
	noteTime,
	pauseAll,
	pinnedTimes,
	SHOWN_KINDS,
	sourceRange,
	sourceSeconds,
} from "../lib/analysis-view.ts";
import { CandidateMemo } from "./CandidateMemo.tsx";
import { useReaVideoOptions } from "./ReaVideoOptions";
import { type ReaVideoAnalysis, ReaVideoSummary } from "./ReaVideoSummary";
import { ReferenceSource } from "./ReferenceSource.tsx";
import { ReferenceStems } from "./ReferenceStems.tsx";

interface Props {
	projectId: string;
	doc: VideoDocument;
	referenceId: string;
	open: boolean;
	editor: DocumentEditor;
	onClose(referenceId: string): void;
}

type KindFilter = NoteKind | "전체";

/** Where the person is on one reference; kept while another one is picked. */
interface View {
	time: number;
	start: string;
	end: string;
	selected: string | null;
	draft: string;
	editing: boolean;
	filter: KindFilter;
}

const NO_DRAFT = { draft: "", editing: false };

const firstView = (asset: Parameters<typeof lengthOf>[0]): View => ({
	time: 0,
	start: "0",
	end: defaultRangeEnd(lengthOf(asset)),
	selected: null,
	...NO_DRAFT,
	filter: "전체",
});

export function ReferenceAnalysis({
	projectId,
	doc,
	referenceId,
	open,
	editor,
	onClose,
}: Props) {
	const refs = referenceAssets(doc);
	const [picked, setPicked] = useState(referenceId);
	const asset = refs.find((a) => a.id === picked);
	const notes = referenceNotes(doc, picked);
	const edit = useStore(editor.store);
	const video = useRef<HTMLVideoElement>(null);
	const root = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLOListElement>(null);
	const activeId = useRef(picked);
	activeId.current = picked;
	const live = useRef(true);
	const [view, setView] = useState(() => firstView(asset));
	const { time, start, end, selected, draft, editing, filter } = view;
	const change = (next: Partial<View>) => setView((v) => ({ ...v, ...next }));
	const [loadedDuration, setLoadedDuration] = useState(0);
	const duration = lengthOf(asset) ?? loadedDuration;
	const [mediaError, setMediaError] = useState("");
	const [mediaLoading, setMediaLoading] = useState(true);
	const [playing, setPlaying] = useState(false);
	const [loop, setLoop] = useState(false);
	const note = notes.find((n) => n.id === selected);
	const range = sourceRange(start, end, duration, pinnedTimes(note));
	const [noteError, setNoteError] = useState("");
	const [models, setModels] = useState<ModelSummary[]>([]);
	const [choice, setChoice] = useState<AnalysisChoice>(() =>
		readAnalysisChoice(projectId),
	);
	const { model, transcript } = choice;
	const choose = (next: Partial<AnalysisChoice>) => {
		const value = { ...choice, ...next };
		setChoice(value);
		writeAnalysisChoice(projectId, value);
	};
	const reaOptions = useReaVideoOptions(models, model, picked);
	// the rea-video result of the last run, per reference (cleared when another reference is picked)
	const [rea, setRea] = useState<{
		readonly id: string;
		readonly analysis: ReaVideoAnalysis;
	} | null>(null);
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState("");
	const [jobError, setJobError] = useState("");
	const views = useRef(new Map<string, View>());
	const pickRef = useRef((id: string) => pick(id));
	pickRef.current = pick;
	useEffect(() => {
		if (referenceId !== activeId.current) pickRef.current(referenceId);
	}, [referenceId]);

	// the models are listed when the 분석 작업면 first opens, not when the editor opens (each listing reads the keychain
	// in the daemon); a remembered model that is no longer listed falls back to 기본 for this run
	useEffect(() => {
		live.current = true;
		void daemon.models(CAPABILITIES.referenceAnalysis).then(
			(m) => {
				if (!live.current) return;
				setModels(m);
				setChoice((c) =>
					c.model === "" || m.some((x) => x.id === c.model)
						? c
						: { ...c, model: "" },
				);
			},
			(e) => {
				if (live.current) setJobError(errorMessage(e));
			},
		);
		return () => {
			live.current = false;
		};
	}, []);

	// Removed sources are not silently replaced. Stop source and stems, retain a clear return path.
	useEffect(() => {
		if (asset) return;
		pauseAll(root.current);
		setPlaying(false);
	}, [asset]);

	const shown =
		filter === "전체" ? notes : notes.filter((n) => noteKind(n) === filter);
	const current = currentNote(shown, time);
	// the list follows the player: while it plays, the current note scrolls into the list's view (the list alone
	// scrolls, so the form below stays where the person is typing)
	const currentId = current?.id;
	useEffect(() => {
		const box = list.current;
		if (!playing || !box || !currentId) return;
		const row = box.querySelector<HTMLElement>(
			`[data-note-id="${CSS.escape(currentId)}"]`,
		);
		if (!row) return;
		// the list is the rows' offset parent (position: relative in analysis.css)
		const top = row.offsetTop;
		if (
			top < box.scrollTop ||
			top + row.offsetHeight > box.scrollTop + box.clientHeight
		)
			box.scrollTop = top - box.clientHeight / 3;
	}, [currentId, playing]);

	function stopMedia() {
		pauseAll(root.current);
		setPlaying(false);
	}
	function close() {
		stopMedia();
		onClose(picked);
	}
	function pick(id: string) {
		views.current.set(picked, view);
		stopMedia();
		setPicked(id);
		setView(views.current.get(id) ?? firstView(refs.find((a) => a.id === id)));
		setLoadedDuration(0);
		setMediaError("");
		setMediaLoading(true);
		setLoop(false);
		setNoteError("");
		setStatus("");
		setJobError("");
	}
	function seek(us: number) {
		const v = video.current;
		if (!v || v.readyState === 0) return;
		const at = Math.max(0, Math.min(duration, us));
		v.currentTime = at / 1e6;
		change({ time: at });
	}
	function setSpan(span: { start?: string; end?: string }) {
		change(span);
		setLoop(false);
	}
	function select(n: Note) {
		if (draft.trim()) {
			setNoteError(
				"작성 중인 노트를 남기거나 비운 뒤 다른 항목을 선택하세요. 입력은 그대로 남아 있습니다.",
			);
			return;
		}
		change({ selected: n.id, ...NO_DRAFT });
		setSpan({
			start: sourceSeconds(n.at_us),
			end: n.end_us === undefined ? "" : sourceSeconds(n.end_us),
		});
		setNoteError("");
		seek(n.at_us);
	}
	async function togglePlay() {
		const v = video.current;
		if (!v) return;
		if (!v.paused) return v.pause();
		if (loop && range?.end && (time < range.start || time >= range.end))
			seek(range.start);
		try {
			await v.play();
		} catch (e) {
			setMediaError(`재생하지 못했습니다: ${errorMessage(e)}`);
		}
	}
	async function save() {
		if (!asset || !range || !draft.trim()) return;
		if (editing && !note) {
			setNoteError(
				"고치던 노트가 삭제됐습니다. 내용을 복사하거나 고치기를 취소해 새 노트로 남겨주세요.",
			);
			return;
		}
		setNoteError("");
		const target = picked;
		const commands =
			editing && note
				? [
						setNote(note.id, {
							text: draft.trim(),
							atUs: range.start,
							endUs: range.end ?? null,
						}),
					]
				: addReferenceNote(picked, draft.trim(), range.start, range.end)
						.commands;
		const result = await editor.apply(
			commands,
			editing ? "레퍼런스 노트 고치기" : "레퍼런스 노트 남기기",
		);
		if (!live.current || activeId.current !== target) return;
		if (result) change(NO_DRAFT);
		else
			setNoteError("노트를 저장하지 못했습니다. 입력은 그대로 남아 있습니다.");
	}
	async function analyze() {
		if (!asset) return;
		const target = picked;
		const here = () => live.current && activeId.current === target;
		const params = reaOptions.params;
		reaOptions.consume();
		setBusy(true);
		setJobError("");
		setStatus("분석 시작");
		setRea(null);
		try {
			const job = await runJob(
				projectId,
				"reference.analyze",
				{
					reference_id: target,
					transcript,
					...(model ? { model } : {}),
					...params,
				},
				(j) => {
					if (here()) setStatus(jobProgressText(j));
				},
			);
			if (here()) {
				const r = job.result as {
					cuts?: number;
					lines?: number;
					analysis?: ReaVideoAnalysis;
				} | null;
				setStatus(`편집점 ${r?.cuts ?? 0}개, 전사 ${r?.lines ?? 0}줄`);
				setRea(r?.analysis ? { id: target, analysis: r.analysis } : null);
			}
		} catch (e) {
			if (here()) setJobError(errorMessage(e));
		} finally {
			if (live.current) setBusy(false);
		}
	}

	if (!open) return null;
	const count = (kind: KindFilter) =>
		kind === "전체"
			? notes.length
			: notes.filter((n) => noteKind(n) === kind).length;
	const kinds: KindFilter[] = [
		"전체",
		...SHOWN_KINDS,
		...(count("다른 노트") > 0 || filter === "다른 노트"
			? (["다른 노트"] as const)
			: []),
	];
	const lanes = kinds.filter(
		(k): k is NoteKind => k !== "전체" && (filter === "전체" || filter === k),
	);
	const percentOf = (us: number) => (us / Math.max(1, duration)) * 100;
	return (
		<Dialog
			labelledBy="reference-analysis-title"
			onClose={close}
			className="reference-workspace-dialog"
			data-testid="reference-analysis-dialog"
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: prevents file drops from bubbling into the production editor; not an interactive drop target. */}
			<div
				ref={root}
				className="reference-workspace"
				data-testid="reference-workspace"
				data-reference-id={picked}
				onDragOver={(e) => e.preventDefault()}
				onDrop={(e) => {
					e.preventDefault();
					e.stopPropagation();
				}}
			>
				<header className="reference-workspace-header">
					<Button
						data-autofocus
						data-testid="reference-analysis-back"
						icon={<BackIcon size={14} />}
						onClick={close}
					>
						제작으로 돌아가기
					</Button>
					<h1 id="reference-analysis-title">레퍼런스 분석</h1>
					<Select
						className="reference-workspace-pick"
						aria-label="분석할 레퍼런스"
						data-testid="analysis-reference-select"
						value={picked}
						disabled={busy || !!draft.trim() || !asset}
						onPick={pick}
						options={refs.map((a) => [a.id, a.name ?? a.id])}
					>
						{asset ? null : <option value={picked}>{picked}</option>}
					</Select>
					{asset ? (
						<div className="reference-workspace-run">
							<Select
								aria-label="분석 모델"
								data-testid="analysis-model"
								value={model}
								onPick={(id) => choose({ model: id })}
							>
								<option value="">기본</option>
								<ModelOptions models={models} />
							</Select>
							<Check
								data-testid="analysis-transcript"
								checked={transcript}
								onCheck={(on) => choose({ transcript: on })}
							>
								전사도 (느림)
							</Check>
							<Button
								variant="primary"
								data-testid="analysis-run"
								icon={busy ? <LoaderIcon spinning /> : undefined}
								disabled={busy}
								onClick={() => void analyze()}
							>
								{busy ? "분석 중" : "분석 실행"}
							</Button>
							<small
								data-testid="analysis-status"
								role="status"
								title={jobError || status}
								className={jobError ? "reference-error" : "dim"}
							>
								{jobError || status}
							</small>
						</div>
					) : null}
				</header>
				{!asset ? (
					<div className="reference-workspace-missing" role="status">
						<h2>이 레퍼런스가 더 이상 없습니다</h2>
						<Button onClick={close}>제작으로 돌아가기</Button>
					</div>
				) : (
					<>
						<aside className="reference-workspace-left">
							<h2>레퍼런스</h2>
							<ReferenceSource asset={asset} />
							<details
								className="reference-workspace-job"
								data-testid="analysis-options"
							>
								<summary>분석 옵션</summary>
								<TaskProviderModels
									capability={CAPABILITIES.referenceAnalysis}
									onSelect={(m) => {
										setModels((old) => [
											...old.filter((x) => x.id !== m.id),
											m,
										]);
										choose({ model: m.id });
									}}
								/>
								{reaOptions.controls}
							</details>
							{rea && rea.id === picked ? (
								<ReaVideoSummary analysis={rea.analysis} />
							) : null}
							<details
								className="reference-workspace-job"
								data-testid="analysis-separate"
							>
								<summary>소리 분리</summary>
								<ReferenceStems projectId={projectId} asset={asset} />
							</details>
						</aside>
						<section
							className="reference-workspace-player"
							aria-label="레퍼런스"
						>
							<div className="reference-workspace-source-label">
								<span>{asset.name ?? asset.id}</span>
								<span>{formatTime(duration)}</span>
							</div>
							<div className="reference-workspace-stage">
								{/* biome-ignore lint/a11y/useMediaCaption: source footage is unchanged; transcript notes are available in the synchronized annotation timeline. */}
								<video
									key={`${asset.id}:${asset.source?.sha256 ?? ""}`}
									ref={video}
									src={daemon.mediaUrl(projectId, asset.id)}
									data-testid="analysis-video"
									data-time-us={time}
									data-playing={playing ? "1" : "0"}
									controls
									playsInline
									preload="metadata"
									onLoadStart={() => {
										setMediaLoading(true);
										setMediaError("");
									}}
									onLoadedMetadata={(e) => {
										e.currentTarget.currentTime = Math.min(
											time / 1e6,
											e.currentTarget.duration,
										);
										setLoadedDuration(
											Math.round(e.currentTarget.duration * 1e6),
										);
										setMediaError("");
									}}
									onLoadedData={() => setMediaLoading(false)}
									onCanPlay={() => setMediaLoading(false)}
									onPlaying={() => setMediaLoading(false)}
									onWaiting={() => setMediaLoading(true)}
									onStalled={() => setMediaLoading(true)}
									onError={() => {
										setMediaLoading(false);
										setPlaying(false);
										setMediaError(
											"레퍼런스를 불러오지 못했습니다. 파일 위치나 영상 형식을 확인하세요.",
										);
									}}
									onPlay={() => setPlaying(true)}
									onPause={() => setPlaying(false)}
									onEnded={(e) => {
										if (loop && range?.end) {
											e.currentTarget.currentTime = range.start / 1e6;
											void e.currentTarget
												.play()
												.catch((error) => setMediaError(errorMessage(error)));
										}
									}}
									onTimeUpdate={(e) => {
										const at = Math.round(e.currentTarget.currentTime * 1e6);
										if (loop && range?.end && at >= range.end) {
											e.currentTarget.currentTime = range.start / 1e6;
											change({ time: range.start });
										} else change({ time: at });
									}}
									onSeeked={(e) =>
										change({
											time: Math.round(e.currentTarget.currentTime * 1e6),
										})
									}
								/>
							</div>
							{mediaLoading && !mediaError ? (
								<div
									role="status"
									className="reference-workspace-media-status"
									data-testid="analysis-video-loading"
								>
									<LoaderIcon spinning inline size={12} /> 레퍼런스 영상
									불러오는 중
								</div>
							) : null}
							{mediaError ? (
								<div role="alert" className="reference-error">
									{mediaError}{" "}
									<Button
										onClick={() => {
											setMediaError("");
											video.current?.load();
										}}
									>
										다시 불러오기
									</Button>
								</div>
							) : null}
							<div className="reference-workspace-transport">
								<Button
									data-testid="analysis-play"
									onClick={() => void togglePlay()}
									disabled={!!mediaError || !duration}
								>
									{playing ? "일시 정지" : "재생"}
								</Button>
								<span className="mono">
									{formatTime(time)} / {formatTime(duration)}
								</span>
								<input
									type="range"
									aria-label="레퍼런스 재생 위치"
									data-testid="analysis-seek"
									min={0}
									max={duration || 1}
									step={1000}
									value={Math.min(time, duration)}
									onChange={(e) => seek(Number(e.target.value))}
								/>
								<Button
									aria-pressed={loop}
									disabled={!range?.end}
									onClick={() => setLoop(!loop)}
								>
									구간 반복
								</Button>
							</div>
						</section>
						<aside className="reference-workspace-right">
							<CandidateMemo asset={asset} />
							<h2>노트</h2>
							<fieldset
								className="reference-workspace-kinds"
								aria-label="노트 종류"
							>
								{kinds.map((kind) => (
									<button
										type="button"
										key={kind}
										aria-pressed={filter === kind}
										data-testid={`analysis-kind-${NOTE_KIND_KEY[kind]}`}
										onClick={() => change({ filter: kind })}
									>
										{kind} {count(kind)}
									</button>
								))}
							</fieldset>
							<ol
								ref={list}
								className="reference-workspace-notes"
								data-testid="analysis-notes"
								aria-label="레퍼런스 노트"
							>
								{shown.map((n) => (
									<li key={n.id}>
										<button
											type="button"
											data-note-id={n.id}
											data-testid={`analysis-note-${n.id}`}
											data-kind={NOTE_KIND_KEY[noteKind(n)]}
											aria-current={current?.id === n.id ? "true" : undefined}
											aria-pressed={selected === n.id}
											onClick={() => select(n)}
										>
											<time className="mono">{noteTime(n)}</time>
											<small>{noteKind(n)}</small>
											<span>{n.text}</span>
										</button>
									</li>
								))}
							</ol>
							{shown.length === 0 ? (
								<p className="dim">
									{notes.length === 0
										? "노트가 없습니다"
										: "이 종류의 노트가 없습니다"}
								</p>
							) : null}
							{note ? (
								<section
									className="reference-workspace-detail"
									data-testid="analysis-note-detail"
								>
									<small>{noteKind(note)}</small>
									<p>{note.text}</p>
									<div>
										<Button
											data-testid="analysis-note-edit"
											onClick={() => {
												if (draft.trim()) {
													setNoteError(
														"작성 중인 노트를 남기거나 비운 뒤 노트를 고쳐주세요.",
													);
													return;
												}
												change({ draft: note.text, editing: true });
											}}
										>
											노트 고치기
										</Button>
										{note.author === "human" ? (
											<Button
												data-testid="analysis-note-delete"
												disabled={edit.pending > 0 || !!draft.trim()}
												onClick={() =>
													void editor
														.apply(
															[deleteNote(note.id)],
															"레퍼런스 노트 지우기",
														)
														.then((r) => {
															if (r) change({ selected: null, ...NO_DRAFT });
														})
												}
											>
												노트 지우기
											</Button>
										) : null}
									</div>
								</section>
							) : null}
							<h2>구간</h2>
							<div className="reference-workspace-range">
								<label>
									시작, 초
									<input
										data-testid="analysis-range-start"
										type="number"
										min={0}
										step={0.1}
										value={start}
										onChange={(e) => setSpan({ start: e.target.value })}
									/>
								</label>
								<label>
									끝, 초
									<input
										data-testid="analysis-range-end"
										type="number"
										min={0}
										step={0.1}
										value={end}
										placeholder="한 시각"
										onChange={(e) => setSpan({ end: e.target.value })}
									/>
								</label>
							</div>
							<div className="reference-workspace-range-actions">
								<Button
									data-testid="analysis-range-now"
									onClick={() =>
										setSpan({ start: sourceSeconds(time), end: "" })
									}
								>
									지금 시각
								</Button>
								<Button
									onClick={() =>
										setSpan({ start: "0", end: sourceSeconds(duration) })
									}
								>
									영상 전체
								</Button>
							</div>
							{!range ? (
								<small className="reference-error" role="alert">
									시작과 끝이 영상 길이 밖이거나 끝이 시작보다 앞입니다.
								</small>
							) : null}
							<label className="reference-workspace-feedback">
								{editing ? "노트 고치기" : "노트"}
								<textarea
									data-testid="analysis-feedback"
									rows={4}
									value={draft}
									onChange={(e) => change({ draft: e.target.value })}
								/>
							</label>
							<Button
								variant="primary"
								data-testid="analysis-feedback-add"
								disabled={!draft.trim() || !range || edit.pending > 0}
								onClick={() => void save()}
							>
								{editing ? "노트 저장" : "노트 남기기"}
							</Button>
							{editing ? (
								<Button
									data-testid="analysis-edit-cancel"
									onClick={() => change(NO_DRAFT)}
								>
									고치기 취소
								</Button>
							) : null}
							{noteError || edit.error ? (
								<p role="alert" className="reference-error">
									{noteError || edit.error}
								</p>
							) : null}
						</aside>
						<section
							className="reference-workspace-timeline"
							aria-label="레퍼런스 타임라인"
							data-testid="analysis-timeline"
						>
							<header>
								<b>레퍼런스 타임라인</b>
							</header>
							<div className="reference-workspace-ruler">
								<span>시각</span>
								<div>
									{[0, 20, 40, 60, 80, 100].map((percent) => (
										<Button
											key={percent}
											style={{ left: `${percent}%` }}
											onClick={() =>
												seek(Math.round((duration * percent) / 100))
											}
										>
											{formatTime(Math.round((duration * percent) / 100))}
										</Button>
									))}
								</div>
							</div>
							{lanes.map((kind) => {
								const placed = annotationLanes(
									notes.filter((n) => noteKind(n) === kind),
									duration,
								);
								const height =
									Math.max(1, ...placed.map((p) => p.lane + 1)) * 26;
								return (
									<div
										className="reference-workspace-row"
										key={kind}
										style={{ height: height + 4 }}
									>
										<span>{kind}</span>
										<div
											className="reference-workspace-lane"
											style={{ height }}
										>
											{range?.end ? (
												<div
													className="reference-workspace-range-mark"
													style={{
														left: `${percentOf(range.start)}%`,
														width: `${percentOf(range.end - range.start)}%`,
													}}
												/>
											) : null}
											{placed.map(({ note: n, lane }) => (
												<Button
													key={n.id}
													className={`reference-workspace-marker ${n.end_us === undefined ? "is-point" : "is-span"}`}
													data-testid={`analysis-marker-${n.id}`}
													aria-label={`${kind} ${formatTime(n.at_us)} ${n.text}`}
													aria-pressed={selected === n.id}
													style={{
														top: lane * 26 + 3,
														left: `${Math.min(99.5, percentOf(n.at_us))}%`,
														width:
															n.end_us === undefined
																? undefined
																: `${percentOf(n.end_us - n.at_us)}%`,
													}}
													title={n.text}
													onClick={() => select(n)}
												>
													{n.end_us === undefined ? (
														<KeyframeIcon size={10} />
													) : (
														n.text
													)}
												</Button>
											))}
											<div
												className="reference-workspace-playhead"
												style={{
													left: `${Math.min(100, percentOf(time))}%`,
												}}
											/>
										</div>
									</div>
								);
							})}
						</section>
					</>
				)}
			</div>
		</Dialog>
	);
}
