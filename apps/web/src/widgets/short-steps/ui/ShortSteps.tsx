// "만들기": the steps of one short in the order a person takes them, for a project made from a frame. Which steps
// show and in which order comes from the document's frame (frameSteps, glossary 만들기 단계): letterbox takes script,
// title + card (and its sound), screen pictures, narration (synthesize, then align the words), subtitles and
// background music; a frame without title lines (manim-dark, the HyperFrames frames) has no title step; a frame with
// a composition renders it instead of taking pictures; manim-dark draws its Manim diagram after the narration. The
// style check is the panel's foot. Each button sends the frame/style commands or
// starts the daemon job the CLI recipe uses; the result comes back through the event stream like any edit (and
// undoes like any edit). Finished steps fold to one line; the one being worked in stays open (#1000). Preview
// and export stay where they are (transport, toolbar).
import { bgmFit } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import type { VoiceRecord } from "@fishcut/core/providers/voice-record";
import {
	type FrameStepId,
	frameSteps,
	styleFor,
	trackOf,
} from "@fishcut/core/templates";
import { audioMixProfile } from "@fishcut/core/templates/audio-mix";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ScriptText, useScriptReadings } from "@/entities/reading";
import {
	useVideoChannel,
	useVoicePresets,
	voiceName,
} from "@/features/channel-voice";
import type { DocumentEditor } from "@/features/edit";
import {
	type CommandJson,
	daemon,
	type ImportAnswer,
	type ModelSummary,
	missingModelId,
	runJob,
} from "@/shared/api";
import { errorMessage, useUnsentInput } from "@/shared/lib";
import { useSettingsSection } from "@/shared/lib/settings-nav.ts";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	Button,
	KeyMissingRow,
	ModelMissingRow,
	Radio,
	RadioGroup,
} from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import {
	assetOf,
	cardSfxSegment,
	currentTitle,
	defaultTitle,
	frameOf,
	NO_VOICES,
	narrationSegment,
	narrationStale,
	narrationState,
	narrationVoices,
	sampleLine,
	sampleParams,
	screenCommands,
	screenJobSegments,
	screenLines,
	scriptCommands,
	scriptLanguage,
	scriptText,
	segmentsOfRole,
	subtitleCommands,
	subtitlesStale,
	synthesizeParams,
	titleCommands,
	titleStale,
	type VoiceOptions,
} from "../lib/short.ts";
import { CardSfx } from "./CardSfx.tsx";
import { useDefaultSounds } from "./DefaultSound.tsx";
import { MusicStep } from "./MusicStep.tsx";
import { MadeNarration, PaidConfirm, UsedVoices } from "./NarrationVoice.tsx";
import { NarratorFields } from "./NarratorFields.tsx";
import { ScreenJob, useScreenJobState } from "./ScreenJob.tsx";
import { Step } from "./Step.tsx";
import { StyleCheck } from "./StyleCheck.tsx";
import { useNarrator } from "./use-narrator.ts";
import { useRun } from "./use-run.ts";
import { chosenModel, VoiceSettings } from "./VoiceSettings.tsx";

export interface ShortStepsProps {
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	/** Another value when the 올릴 채널 of this video is to be read again. */
	channelRevision?: string;
	/** A 시험 듣기 is about to play: the timeline's own sound stops. */
	onSound?: () => void;
}

const seconds = (us: number) => `${(us / 1e6).toFixed(1)}초`;

/** What a step is in: finished, waiting for an earlier step, or ready. */
interface StepPlan {
	done: boolean;
	/** What it waits for ("" when it is ready). */
	waits: string;
	/** It was made once and no longer matches the script. */
	off?: boolean;
	/** A job of the step is running, or failed and says so: the step stays the current one. */
	hold?: boolean;
	busy?: boolean;
	/** What it lacks, when that is not simply "아직 없음". */
	lacks?: string;
	summary: string;
}

const NARRATION_STATE = {
	none: "아직 없음",
	rendering: "만드는 중",
	synthesized: "단어 시각 전",
	aligned: "완료",
} as const;

export function ShortSteps({
	projectId,
	doc,
	editor,
	channelRevision = "",
	onSound,
}: ShortStepsProps) {
	const frame = frameOf(doc);
	const style = frame ? styleFor(doc, frame) : undefined;
	const bgmBelowVoiceDb = frame
		? (frame.audio.bgm?.under_db ??
			audioMixProfile(style?.audio.mix_profile).bgm_below_voice_db)
		: audioMixProfile().bgm_below_voice_db;
	// the voice the narration was made with, and the ones made before it (나레이션 목소리 기록)
	const voices = frame ? narrationVoices(doc, frame) : NO_VOICES;
	const language = style ? scriptLanguage(doc, style) : "";
	const narrates = !!frame && !!trackOf(frame, "narration");
	const [script, setScript] = useState(() => scriptText(doc));
	// 읽기 (#2168): the saved lines with the words that are read differently marked, from the synthesis's own rule
	const readings = useScriptReadings(doc);
	const hasReadings = doc.script.lines.some(
		(l) =>
			readings.spansOf(l.text).length > 0 ||
			readings.unreadOf(l.text).length > 0,
	);
	// the Latin-letter words with no reading (#2193): the daemon refuses to speak them (`reading_missing`), so the panel
	// says so before the narration is asked for
	const unreadCount = new Set(
		doc.script.lines.flatMap((l) =>
			readings.unreadOf(l.text).map((w) => w.written.toLowerCase()),
		),
	).size;
	// the script is shown as the read view (caption text, the words read differently marked) until the person edits it;
	// a script with no lines starts in the editor
	const [editing, setEditing] = useState(false);
	const scriptArea = useRef<HTMLTextAreaElement>(null);
	const scriptEditing = editing || doc.script.lines.length === 0;
	const editScript = () => setEditing(true);
	// the box takes focus when the person opens it
	useEffect(() => {
		if (editing) scriptArea.current?.focus();
	}, [editing]);
	const leaveScriptEditor = () => {
		setEditing(false);
		setScript(shownScript);
	};
	const titleCount = frame ? (frame.regions.title?.lines ?? 0) : 2;
	const [title, setTitle] = useState<string[]>(
		() => (frame && currentTitle(doc, frame)) || defaultTitle(doc, titleCount),
	);
	const [screenLine, setScreenLine] = useState("");
	const [voiceReady, setVoiceReady] = useState(false);
	const [voiceTrouble, setVoiceTrouble] = useState<string | null>(null);
	const [models, setModels] = useState<ModelSummary[] | null>(null);
	const [modelsError, setModelsError] = useState<string | null>(null);
	const [modelsRevision, setModelsRevision] = useState(0);
	const settingsSection = useSettingsSection();
	const focusRevision = useFocusRevision();
	const { run: narration, start: startNarration } = useRun();
	// the model the daemon refused the last run for: its files are not on this machine
	const refused = missingModelId(narration.failure);
	// the Manim and composition steps keep their model and progress while folded
	const manimState = useScreenJobState();
	const compositionState = useScreenJobState();
	// the step the person opened or worked in (null: folded them all), and the current step it was picked under: when
	// the current step changes (it was finished, or an earlier one was undone) the pick is dropped and the new
	// current step opens. 대본 단계 saves and the next opens; the screen step is the exception (see openId)
	const [pick, setPick] = useState<{ id: string | null; under: string } | null>(
		null,
	);
	// the one-time confirmation of a paid call (an API voice): spent when a call starts, gone when the voice changes
	const [paid, setPaid] = useState(false);
	const screenInput = useRef<HTMLInputElement>(null);
	const defaults = useDefaultSounds(projectId, frame?.id);
	const channel = useVideoChannel(projectId, channelRevision, narrates);
	const presets = useVoicePresets(narrates);
	const narrator = useNarrator({
		projectId,
		style: narrates ? style?.id : undefined,
		language,
		channel,
		voices,
		models,
		presets,
	});

	// the narration settings list what the daemon's catalog has. Read again when a model's files may have come or gone:
	// one was fetched or refused here, the settings closed, or the window got the focus back (`models download` in a terminal)
	useEffect(() => {
		if (settingsSection) return;
		void [focusRevision, modelsRevision, refused];
		return whileLive(
			daemon.refreshModels(),
			(list) => {
				setModels(list);
				setModelsError(null);
			},
			(e) => {
				setModels((old) => old ?? []);
				setModelsError(errorMessage(e));
			},
		);
	}, [settingsSection, focusRevision, modelsRevision, refused]);

	// a script changed elsewhere (CLI, undo) shows up here unless the person is typing
	const shownScript = scriptText(doc);
	const typing = useRef(false);
	useUnsentInput(script !== shownScript);
	useEffect(() => {
		if (!typing.current) setScript(shownScript);
	}, [shownScript]);
	// the title inputs show the placed title, else the first script line split in two until the person types
	const placedTitle = frame ? currentTitle(doc, frame) : undefined;
	const titleTyped = useRef(false);
	const firstLine = doc.script.lines[0]?.text ?? "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: follow the placed title's text and the first line, not the doc object
	useEffect(() => {
		if (placedTitle) setTitle(placedTitle);
		else if (!titleTyped.current) setTitle(defaultTitle(doc, titleCount));
	}, [placedTitle?.join("\n"), firstLine, titleCount]);

	// a confirmation is for the voice it was given for
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new model or voice takes it back
	useEffect(() => {
		setPaid(false);
	}, [narrator.choice.model, narrator.choice.voice]);

	if (!frame || !style) return null;
	const steps = frameSteps(frame);
	/** The step's number in this frame's list; 0 when the frame has no such step. */
	const at = (id: FrameStepId) => steps.findIndex((s) => s.id === id) + 1;
	const lines = screenLines(doc, frame);
	const screens = segmentsOfRole(doc, frame, "screen");
	const screensPerLine = new Map<string, number>();
	for (const s of screens) {
		const line = s.anchors?.start?.word_id.split(".w")[0] ?? "";
		screensPerLine.set(line, (screensPerLine.get(line) ?? 0) + 1);
	}
	const nextLine =
		lines.find((l) => !screensPerLine.has(l.id))?.id ?? lines[0]?.id ?? "";
	const lineForScreen = lines.some((l) => l.id === screenLine)
		? screenLine
		: nextLine;
	const state = narrates ? narrationState(doc, frame) : "none";
	const stale = narrates ? narrationStale(doc, frame, readings) : null;
	const hasTitle = !!placedTitle;
	const titleOff = hasTitle ? titleStale(doc, frame) : null;
	const subtitles = segmentsOfRole(doc, frame, "subtitle");
	const subtitlesOff = subtitlesStale(doc, frame);
	const bgm = segmentsOfRole(doc, frame, "bgm")[0];
	const fit = bgmFit(doc, frame);
	const narrationSeg = narrates ? narrationSegment(doc, frame) : undefined;
	const hasLines = doc.script.lines.length > 0;
	const narrationDone = !narrates || (state === "aligned" && !stale);
	const built = !!frame.composition?.tool;
	const compositions = screenJobSegments(doc, frame, "composition").length;
	const manims = screenJobSegments(doc, frame, "manim").length;
	const afterScript = hasLines ? "" : "대본 뒤";
	const afterNarration = afterScript || (narrationDone ? "" : "나레이션 뒤");
	const nameOf = (r: VoiceRecord) =>
		voiceName(
			presets.presets,
			models,
			language,
			r,
			r === voices.now ? voices.rate : undefined,
		);
	/** How far a step whose screen one job draws is. */
	const jobPlan = (made: number, { run }: typeof manimState) => ({
		done: made > 0,
		hold: run.busy || !!run.error,
		busy: run.busy,
		summary: `${made}개`,
	});
	// what each step is in, in the order they are shown (and what a step that was finished once and no longer matches
	// the script says)
	const plan: Record<FrameStepId, StepPlan> = {
		script: {
			done: hasLines,
			waits: "",
			summary: `${doc.script.lines.length}줄`,
		},
		title: {
			done: hasTitle && !titleOff,
			off: !!titleOff,
			waits: doc.script.lines.length < 2 ? "대본 뒤" : "",
			lacks: titleOff ? "대본과 다름" : undefined,
			summary: placedTitle
				? `${placedTitle.join(" / ")}${cardSfxSegment(doc, frame) ? ", 효과음" : ""}`
				: "",
		},
		composition: {
			...jobPlan(compositions, compositionState),
			waits: afterScript || (built && state !== "aligned" ? "나레이션 뒤" : ""),
		},
		screen: {
			done: screens.length > 0,
			waits: afterScript,
			summary: `${screens.length}개`,
		},
		narration: {
			done: state === "aligned" && !stale,
			off: !!stale,
			waits: afterScript,
			lacks: stale
				? "대본과 다름"
				: narration.busy
					? "만드는 중"
					: NARRATION_STATE[state],
			summary: narrationSeg
				? [
						seconds(narrationSeg.duration_us),
						voices.now ? nameOf(voices.now) : "",
					]
						.filter(Boolean)
						.join(", ")
				: "",
		},
		manim: {
			...jobPlan(manims, manimState),
			waits: narrationSeg && state !== "rendering" ? "" : "나레이션 뒤",
		},
		subtitles: {
			done: subtitles.length > 0 && subtitlesOff === 0,
			off: subtitlesOff > 0,
			waits: afterNarration,
			lacks: subtitlesOff > 0 ? "대본과 다름" : undefined,
			summary: `${subtitles.length}개`,
		},
		bgm: {
			done: !!bgm && fit?.state === "fits",
			off: !!bgm,
			waits: afterNarration,
			lacks: bgm ? "길이 안 맞음" : undefined,
			summary:
				bgm && fit
					? `${assetOf(doc, bgm)?.name ?? "음악"}, ${seconds(fit.bgm_end_us - bgm.at_us)}`
					: "",
		},
	};
	const currentId =
		steps.find(({ id }) => {
			const p = plan[id];
			return (!p.done || p.hold) && !p.waits;
		})?.id ?? "";
	// the screen step is where pictures are added line by line: once worked in it stays open past the current step
	const picked =
		pick && (pick.under === currentId || pick.id === "screen")
			? { id: pick.id }
			: null;
	const openId = picked ? picked.id : currentId;
	/** A step of the frame with its number, its name and what it is in; nothing when the frame has no such step. */
	const stepOf = (id: FrameStepId, body: ReactNode) => {
		const { done, waits, off, busy, lacks = "아직 없음", summary } = plan[id];
		return at(id) ? (
			<Step
				n={at(id)}
				id={id}
				title={steps[at(id) - 1]?.label ?? ""}
				status={done ? "done" : waits ? "blocked" : off ? "stale" : "todo"}
				state={busy ? "만드는 중" : done ? summary : waits || lacks}
				open={openId === id}
				picked={picked?.id === id}
				onActivate={(v) => setPick({ id: v, under: currentId })}
			>
				{body}
			</Step>
		) : null;
	};
	const screenJob = (
		kind: "manim" | "composition",
		state: typeof manimState,
		ready: boolean,
	) =>
		stepOf(
			kind,
			<ScreenJob
				projectId={projectId}
				doc={doc}
				frame={frame}
				editor={editor}
				kind={kind}
				state={state}
				ready={ready}
			/>,
		);
	const compositionStep = screenJob(
		"composition",
		compositionState,
		!built || state === "aligned",
	);

	const importInto = async (
		files: FileList | null,
		place: (m: ImportAnswer) => CommandJson[],
		label: string,
	) => {
		for (const file of Array.from(files ?? [])) {
			const media = await editor.importMedia(file);
			if (media) await editor.apply(place(media), label);
		}
	};

	// the model that reads
	const narratorModel = chosenModel(models ?? [], language, narrator.choice);
	// is it an API (paid) one?
	const paidVoice = narratorModel?.runs === "api";
	// a model that is not on this machine: the one the last run was refused for (a style's speaker can read with another
	// model than the narrator), else the narrator's. The run stays open to the person: the daemon knows which model reads
	// each line, the screen only guesses it
	const refusedModel = models?.find((m) => m.id === refused);
	const absent = [refusedModel, narratorModel].find(
		(m) => m?.state === "missing",
	);
	// a refusal is over when its model is here
	const narrationError =
		refusedModel?.state === "configured" ? null : narration.error;
	// nobody is known to read (the channel's voice is gone, say): the line under the voice tells why
	const noNarrator = !narrator.own && !narrator.rule;
	const sampleOf = (o: VoiceOptions, confirm: boolean) => {
		const line = sampleLine(doc);
		return line ? sampleParams(doc, style, line, o, confirm) : null;
	};

	/** Make the narration with the voice that reads, or with `pick` (a voice made before, one click). */
	const narrate = async (pick?: { options: VoiceOptions; api: boolean }) => {
		const o = pick?.options ?? narrator.run;
		const api = pick?.api ?? paidVoice;
		if (api) setPaid(false);
		// the synthesis and the alignment are one switch: one undo takes both back
		const group = `narration_${crypto.randomUUID().slice(0, 8)}`;
		const making = "나레이션 만드는 중";
		await startNarration(making, "나레이션과 단어 시각 완료", async (say) => {
			// the channel on the screen is the one this narration is made for: the daemon reads with its voice, and the
			// publish panel shows it. It was only suggested until now
			if (channel.shown && !channel.picked)
				await channel.pick(channel.shown.id);
			const synth = await runJob(
				projectId,
				"speech.synthesize",
				{
					...synthesizeParams(doc, frame, style, o),
					...(api ? { confirm_paid: true } : {}),
					group,
				},
				say(making, 0, 0.5),
			);
			const segmentId =
				(synth.result?.segment_id as string | undefined) ??
				narrationSegment(doc, frame)?.id;
			if (!segmentId)
				throw new Error("나레이션 작업이 조각을 돌려주지 않았습니다");
			await runJob(
				projectId,
				"speech.align",
				{
					segment_id: segmentId,
					...(o.alignModel ? { model: o.alignModel } : {}),
					group,
				},
				say("단어 시각 맞추는 중", 0.5, 0.5),
			);
		});
	};

	const narrationText =
		narrationError ??
		(narration.busy
			? narration.message
			: unreadCount > 0
				? `읽는 소리가 없는 영문 ${unreadCount}개가 있습니다. 대본 단계에서 정하세요`
				: stale
					? "대본과 다름"
					: (voiceTrouble ?? (narration.message || NARRATION_STATE[state])));

	return (
		<aside
			className="short-steps"
			aria-label="만들기"
			data-testid="short-steps"
			data-frame={frame.id}
			data-style={style.id}
		>
			<div className="short-steps-body">
				<h2>
					만들기 <span className="badge">{frame.label}</span>{" "}
					<span className="badge">{style.label}</span>
				</h2>

				{stepOf(
					"script",
					<>
						<p className="dim step-hint">
							한 줄이 대본 한 줄입니다.
							{at("title") ? " 첫 줄은 제목으로 읽습니다." : ""}
						</p>
						{scriptEditing ? (
							<>
								<textarea
									ref={scriptArea}
									className="insp-textarea"
									rows={7}
									data-testid="script-text"
									aria-label="대본"
									value={script}
									onFocus={() => {
										typing.current = true;
									}}
									onBlur={() => {
										typing.current = false;
									}}
									onChange={(e) => setScript(e.target.value)}
									onKeyDown={(e) => {
										// Esc leaves the editor only when nothing is unsaved (the text is not thrown away by a key)
										if (
											e.key === "Escape" &&
											script === shownScript &&
											doc.script.lines.length > 0
										) {
											e.stopPropagation();
											leaveScriptEditor();
										}
									}}
								/>
								<div className="script-actions">
									<Button
										data-testid="script-save"
										disabled={script.trim() === "" || script === shownScript}
										onClick={async () => {
											await editor.apply(
												scriptCommands(doc, script, style),
												"대본",
											);
											setEditing(false);
										}}
									>
										대본 저장
									</Button>
									{doc.script.lines.length > 0 ? (
										<Button
											data-testid="script-cancel"
											onClick={leaveScriptEditor}
										>
											취소
										</Button>
									) : null}
								</div>
							</>
						) : (
							// the read view: a click on the text (not on a marked word, which opens its reading) or Enter on the focused
							// block edits the script; the 대본 고치기 button is the same for a pointer or a keyboard
							// biome-ignore lint/a11y/useSemanticElements: a fieldset brings a frame and a legend this block does not want
							<div
								className="reading-lines"
								data-testid="reading-lines"
								role="group"
								// biome-ignore lint/a11y/noNoninteractiveTabindex: Enter on the block edits the script; it names its action
								tabIndex={0}
								aria-label="대본. Enter로 고칩니다"
								onClick={(e) => {
									// a portal's events bubble through React: only clicks on this block's own DOM count
									if (!e.currentTarget.contains(e.target as Node)) return;
									if ((e.target as HTMLElement).closest("button")) return;
									editScript();
								}}
								onKeyDown={(e) => {
									if (e.key === "Enter" && e.target === e.currentTarget) {
										e.preventDefault();
										editScript();
									}
								}}
							>
								<ol>
									{doc.script.lines.map((l) => (
										<li key={l.id} data-line={l.id}>
											<ScriptText
												text={l.text}
												readings={readings}
												onProject={async (written, spoken) => {
													await editor.apply(
														{
															type: "script.set_reading",
															params: {
																written,
																...(spoken !== undefined ? { spoken } : {}),
															},
														},
														"읽기",
													);
												}}
											/>
										</li>
									))}
								</ol>
							</div>
						)}
						{!scriptEditing ? (
							<>
								{hasReadings ? (
									<p className="dim step-hint">
										밑줄 친 말은 음성 모델이 위의 작은 글처럼 읽습니다. 눌러서
										읽는 소리를 고칩니다.
									</p>
								) : null}
								{unreadCount > 0 ? (
									<p
										className="warn step-hint"
										data-testid="reading-unread-hint"
									>
										&quot;읽기 없음&quot;이 붙은 영문 {unreadCount}개는 읽는
										소리를 정해야 나레이션을 만들 수 있습니다. 눌러서 한국어
										공식 표기를 적습니다.
									</p>
								) : null}
								<Button data-testid="script-edit" onClick={editScript}>
									대본 고치기
								</Button>
							</>
						) : null}
						{stale ? (
							<p className="warn step-hint" data-testid="script-stale">
								나레이션을 만든 뒤에 대본이 바뀌었습니다. {at("narration")}
								단계에서 나레이션을 다시 만드세요.
							</p>
						) : null}
					</>,
				)}

				{stepOf(
					"title",
					<>
						{titleOff && placedTitle ? (
							<div
								className="step-notice"
								role="status"
								data-testid="title-stale"
								data-reason={titleOff}
							>
								<p className="step-notice-text">
									{titleOff === "old-title"
										? "이 제목은 예전 방식으로 넣어 대본 끝 단어에 묶여 있습니다. 대본이 길어지면 영상 끝까지 가지 않습니다."
										: "대본 첫 두 줄이 바뀌어 제목 카드가 다른 줄에서 끝납니다."}
								</p>
								<Button
									className="step-primary"
									data-testid="title-refit"
									onClick={() =>
										void editor.apply(
											titleCommands(doc, frame, style, placedTitle),
											"제목과 카드",
										)
									}
								>
									제목 다시 맞추기
								</Button>
							</div>
						) : null}
						{Array.from({ length: titleCount }, (_, i) => i).map((i) => (
							<input
								key={i}
								className="insp-input step-input"
								data-testid={`title-${i + 1}`}
								aria-label={`제목 ${i + 1}줄`}
								placeholder={`제목 ${i + 1}줄`}
								value={title[i] ?? ""}
								onChange={(e) => {
									titleTyped.current = true;
									setTitle((t) =>
										Array.from({ length: titleCount }, (_, k) =>
											k === i ? e.target.value : (t[k] ?? ""),
										),
									);
								}}
							/>
						))}
						<Button
							data-testid="title-save"
							disabled={
								doc.script.lines.length < 2 ||
								title.length !== titleCount ||
								title.some((t) => !t.trim())
							}
							title={
								doc.script.lines.length < 2
									? "대본이 두 줄 이상 필요합니다"
									: ""
							}
							onClick={() =>
								void editor.apply(
									titleCommands(
										doc,
										frame,
										style,
										title.map((t) => t.trim()),
									),
									"제목과 카드",
								)
							}
						>
							{hasTitle ? "제목 바꾸기" : "제목 넣기"}
						</Button>
						{hasTitle && frame.card ? (
							<CardSfx
								doc={doc}
								frame={frame}
								editor={editor}
								defaults={defaults}
							/>
						) : null}
					</>,
				)}

				{built ? null : compositionStep}

				{stepOf(
					"screen",
					<>
						<p className="dim step-hint">
							고른 대본 줄이 읽히는 동안 화면 영역에 나옵니다. 지금{" "}
							{screens.length}개.
						</p>
						<RadioGroup
							className="line-list"
							aria-label="화면 자료를 붙일 대본 줄"
							data-testid="screen-line"
							data-value={lineForScreen}
							value={lineForScreen}
							onValueChange={setScreenLine}
						>
							{lines.length === 0 ? (
								<p className="dim step-hint">대본을 먼저 저장하세요.</p>
							) : null}
							{lines.map((l) => {
								const n = screensPerLine.get(l.id) ?? 0;
								return (
									<label
										key={l.id}
										className={`line-option${l.id === lineForScreen ? " is-picked" : ""}`}
										data-line={l.id}
										data-screens={n}
									>
										<Radio value={l.id} className="line-radio" />
										<span className="line-n">
											{doc.script.lines.indexOf(l) + 1}
										</span>
										<span className="line-text">{l.text}</span>
										{n > 0 ? (
											<span className="badge" title={`화면 자료 ${n}개`}>
												자료 {n}
											</span>
										) : null}
									</label>
								);
							})}
						</RadioGroup>
						<Button
							data-testid="screen-import"
							disabled={!lineForScreen}
							onClick={() => screenInput.current?.click()}
						>
							이 줄에 파일 넣기
						</Button>
						<FileInput
							ref={screenInput}
							accept="image/*,video/*"
							data-testid="screen-input"
							onFiles={(files) =>
								importInto(
									files,
									(m) => screenCommands(doc, frame, style, m, lineForScreen),
									"화면 자료",
								)
							}
						/>
					</>,
				)}

				{stepOf(
					"narration",
					<>
						<p className="dim step-hint">
							대본을 음성으로 읽고 단어마다 시각을 잽니다.{" "}
							{at("title")
								? "제목, 카드, 화면 자료가 그 시각을 따라갑니다."
								: at("manim")
									? "Manim 도식과 자막이 그 시각을 따라갑니다."
									: "화면 자료와 자막이 그 시각을 따라갑니다."}
						</p>
						<NarratorFields
							projectId={projectId}
							narrator={narrator}
							channel={channel}
							presets={presets}
							models={models}
							language={language}
							api={paidVoice}
							paidOk={paid}
							onPaidUsed={() => setPaid(false)}
							sampleParams={sampleOf}
							onSound={onSound}
						/>
						{narratorModel?.state === "key_missing" ? (
							<KeyMissingRow
								name={narratorModel.label}
								keyName={narratorModel.key_name ?? undefined}
								testId="narration-key-missing"
							/>
						) : null}
						{absent ? (
							<ModelMissingRow
								key={absent.id}
								model={absent}
								onComplete={() => setModelsRevision((n) => n + 1)}
							/>
						) : null}
						{paidVoice || voices.made.some((r) => r.runs === "api") ? (
							<PaidConfirm checked={paid} onChange={setPaid} />
						) : null}
						<MadeNarration
							voices={voices}
							nameOf={nameOf}
							next={narrator.name}
						/>
						{stale && !narration.busy ? (
							<div
								className="step-notice"
								role="status"
								data-testid="narration-stale"
								data-lines={stale.lines}
								data-words={stale.words}
							>
								<p className="step-notice-text">
									나레이션을 만든 뒤에 대본이 바뀌었습니다
									{stale.lines > 0 ? `: ${stale.lines}줄이 다릅니다` : ""}.
									{stale.words > 0
										? ` 단어 ${stale.words}개는 시각을 재지 않은 추정 시각입니다.`
										: ""}{" "}
									지금 나레이션은 바뀌기 전 대본을 읽습니다.
								</p>
								<Button
									className={absent ? undefined : "step-primary"}
									data-testid="narration-stale-run"
									disabled={noNarrator || (paidVoice && !paid)}
									onClick={() => void narrate()}
								>
									나레이션 다시 만들기
								</Button>
							</div>
						) : (
							<Button
								className={
									state === "none" && !absent ? "step-primary" : undefined
								}
								data-testid="narration-run"
								disabled={
									narration.busy ||
									noNarrator ||
									!voiceReady ||
									doc.script.lines.length === 0 ||
									unreadCount > 0 ||
									(paidVoice && !paid)
								}
								onClick={() => void narrate()}
							>
								{state === "none" ? "나레이션 만들기" : "나레이션 다시 만들기"}
							</Button>
						)}
						<div
							className="step-status"
							data-testid="narration-status"
							data-state={
								narration.busy
									? "busy"
									: narrationError
										? "failed"
										: stale
											? "stale"
											: state
							}
						>
							{narration.busy ? (
								<progress max={1} value={narration.progress} />
							) : null}
							<span
								className={
									narrationError ||
									((unreadCount > 0 || voiceTrouble) && !narration.busy)
										? "warn"
										: "dim"
								}
							>
								{narrationText}
							</span>
						</div>
						<UsedVoices
							projectId={projectId}
							models={models}
							voices={voices}
							nameOf={nameOf}
							busy={narration.busy}
							paidOk={paid}
							onPaidUsed={() => setPaid(false)}
							sampleParams={sampleOf}
							onRun={(o, api) => {
								const { alignModel } = narrator.choice;
								void narrate({
									options: { ...o, ...(alignModel ? { alignModel } : {}) },
									api,
								});
							}}
							{...(onSound ? { onSound } : {})}
						/>
						<VoiceSettings
							models={models}
							error={modelsError}
							language={language}
							value={narrator.choice}
							rule={narrator.own ? undefined : narrator.rule}
							presets={presets}
							onChange={narrator.change}
							onReady={setVoiceReady}
							onTrouble={setVoiceTrouble}
						/>
					</>,
				)}

				{built ? compositionStep : null}

				{screenJob(
					"manim",
					manimState,
					!!narrationSeg && state !== "rendering",
				)}

				{stepOf(
					"subtitles",
					<>
						<p className="dim step-hint">
							대본 단어로 자막을 다시 만듭니다(나레이션 뒤에 누르면 실측 시각).
						</p>
						{subtitlesOff > 0 ? (
							<p
								className="warn step-hint"
								role="status"
								data-testid="subtitles-stale"
								data-lines={subtitlesOff}
							>
								자막이 지금 대본과 다릅니다: {subtitlesOff}줄이 자막에 없거나
								바뀌기 전 글입니다. 자막을 다시 만드세요.
							</p>
						) : null}
						<Button
							className={subtitlesOff > 0 ? "step-primary" : undefined}
							data-testid="subtitles-build"
							disabled={doc.script.lines.length === 0}
							onClick={() =>
								void editor.apply(subtitleCommands(frame, style), "자막")
							}
						>
							{subtitles.length > 0 ? "자막 다시 만들기" : "자막 만들기"}
						</Button>
					</>,
				)}

				{stepOf(
					"bgm",
					<MusicStep
						doc={doc}
						frame={frame}
						editor={editor}
						defaults={defaults}
						fit={fit}
						belowVoiceDb={bgmBelowVoiceDb}
					/>,
				)}
			</div>
			<StyleCheck projectId={projectId} doc={doc} style={style} />
		</aside>
	);
}
