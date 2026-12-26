// The 글자 and 자막 tools of the left area (CapCut식 글자 메뉴, #1143; categories in pages/editor CATEGORIES):
//   add   a 기본 글자 (or 기본 자막) card: a click puts a text segment at the playhead, a drag puts it where it is
//         dropped on the timeline (TEXT_DRAG_TYPE). 글자 goes on the 글자 track, 자막 on a subtitle track
//         (features/edit addText; the commands are the page's, this panel only asks).
//   auto  자동 자막 (glossary): the job `captions.generate` hears what the timeline plays and puts it on a 자막 track,
//         one history entry. Source language, the hearing model, 현재 자막 지우기, 만들기. The two lists sit under
//         their labels at the panel's width; 현재 자막 지우기 (left) and 만들기 (right) are a row fixed at the bottom
//         of the panel while the fields above scroll (CapCut식).
//   file  자막 파일 (glossary): an .srt (or .vtt) file the person picks becomes subtitle segments, one history entry,
//         through core's captionCommands (the job uses the same builder).
//   mine     내 프리셋 (glossary, #1162): the looks the person saved (daemon `/api/text-styles`); × removes one.
//   effects  글자 효과 (glossary): effect presets (`group: "effect"`).
//   combos   글자 조합 (glossary): several texts placed together (text.insert_combo).
//            Their cards act alike (CapCut식 동작, useCard): a click shows a 카드 미리보기 (a dry run drawn by the
//            미리보기, no edit), + puts a new 글자 with that look, or the combo, at the playhead as one entry and
//            selects it. The selected text is never restyled from here (the inspector's preset grid does that).
//   auto also holds 이중 언어 자막 (glossary): a language list, 없음 first; with a translation model 만들기 then runs
//         the job captions.translate; without one the panel says so and shows the CLI lines an agent runs
//         (.agents/skills/fishcut/references/bilingual-subtitles.md).
import type { VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { VERSION_LANGUAGES } from "@fishcut/core/project";
import {
	captionCommands,
	findPreset,
	parseSrt,
	TRANSLATION_LANGUAGES,
} from "@fishcut/core/templates";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	cardPreview,
	lookBackdrop,
	lookStyle,
	myPresetsVersion,
	TEXT_COMBOS,
	TEXT_EFFECT_PRESETS,
} from "@/entities/text-style";
import {
	addText,
	type DocumentEditor,
	dimmedProps,
	insertCombo,
	newAssetId,
	newSegmentId,
	newTrackId,
	TEXT_DEFAULT_CONTENT,
	TEXT_DEFAULT_US,
	TEXT_DRAG_TYPE,
	useDraftChecks,
} from "@/features/edit";
import { LANGUAGE_LABEL } from "@/features/language-version";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import {
	type CommandJson,
	daemon,
	jobProgressText,
	type ModelSummary,
	type MyPreset,
	runJob,
	useCli,
	useLoadModels,
} from "@/shared/api";
import { errorMessage, useStore } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import {
	Button,
	CaptionIcon,
	CloseIcon,
	LoaderIcon,
	ModelOptions,
	PlusIcon,
	Radio,
	RadioGroup,
	TextIcon,
} from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import { Select } from "@/shared/ui/Select.tsx";

export interface TextPanelProps {
	/** true: the 자막 tool; false: the 글자 tool. */
	subtitle: boolean;
	/** The category picked in the tool's list (pages/editor CATEGORIES). */
	category: string | undefined;
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	/** A click on the 기본 글자 / 기본 자막 card: `made` is the batch it sends (the one a draft project was asked about). */
	onAdd(subtitle: boolean, made: TextBatch): void;
	selection: Selection;
	playback: Playback;
	/** The project folder, for the CLI lines the 이중 언어 자막 option shows. */
	projectDir?: string | undefined;
}

const newId = (prefix: string) =>
	prefix === "seg"
		? newSegmentId()
		: prefix === "trk"
			? newTrackId()
			: newAssetId();

/** The 기본 글자 / 기본 자막 card: click adds at the playhead, drag drops it on the timeline. */
/** What the 기본 글자 / 기본 자막 card sends: `addText`'s batch and the segment it makes. */
export type TextBatch = ReturnType<typeof addText>;

function AddCard({
	subtitle,
	onAdd,
	doc,
	playback,
}: {
	subtitle: boolean;
	onAdd(subtitle: boolean, made: TextBatch): void;
	doc: VideoDocument;
	playback: Playback;
}) {
	const name = subtitle ? "기본 자막" : TEXT_DEFAULT_CONTENT;
	const { time_us } = useStore(playback.store);
	// the batch a click sends, made once per document and playhead so its new ids stay put: a CapCut draft project is
	// asked about this very batch, and the click sends it (#1534)
	const made = useMemo(
		() => addText(doc, time_us, { subtitle }),
		[doc, time_us, subtitle],
	);
	const checks = useDraftChecks({ add: made.commands });
	return (
		<section
			className="studio-layers text-panel"
			aria-label={subtitle ? "자막 더하기" : "글자 더하기"}
			data-testid={subtitle ? "subtitle-panel" : "text-panel"}
		>
			<ul className="text-cards">
				<li>
					<button
						type="button"
						className="text-card"
						data-testid={subtitle ? "add-subtitle" : "add-text"}
						draggable
						onDragStart={(e) => {
							e.dataTransfer.setData(
								TEXT_DRAG_TYPE,
								subtitle ? "subtitle" : "text",
							);
							e.dataTransfer.effectAllowed = "copy";
						}}
						{...dimmedProps(
							checks.refusal("add"),
							`${name}: 눌러서 재생 헤드에 넣기, 타임라인으로 끌어 놓기`,
						)}
						onClick={() => {
							if (!checks.blocked("add")) onAdd(subtitle, made);
						}}
					>
						<span className={`text-card-face${subtitle ? " is-subtitle" : ""}`}>
							{subtitle ? <CaptionIcon /> : <TextIcon />}
							{name}
						</span>
					</button>
				</li>
			</ul>
		</section>
	);
}

/** "현재 자막 지우기": the text segments on the subtitle tracks go first. */
function ReplaceBox({
	id,
	value,
	onChange,
}: {
	id: string;
	value: boolean;
	onChange(v: boolean): void;
}) {
	return (
		<Check
			className="captions-replace"
			data-testid={id}
			checked={value}
			onCheck={onChange}
		>
			<span>현재 자막 지우기</span>
		</Check>
	);
}

/** 자동 자막: the job captions.generate on the timeline's recorded sound. */
function AutoCaptions({
	projectId,
	doc,
	projectDir,
}: {
	projectId: string;
	doc: VideoDocument;
	projectDir?: string | undefined;
}) {
	const [language, setLanguage] = useState(doc.language ?? "ko");
	const [models, setModels] = useState<ModelSummary[]>([]);
	/** The 이중 언어 자막 language; "" is 없음. */
	const [bilingual, setBilingual] = useState("");
	const [translators, setTranslators] = useState<ModelSummary[] | null>(null);
	const [model, setModel] = useState("");
	const [replace, setReplace] = useState(false);
	const { busy, error, run } = useWork();
	const [message, setMessage] = useState("");
	useLoadModels("alignment", setModels);
	useLoadModels("translation", setTranslators);
	const translate = Boolean(bilingual) && (translators?.length ?? 0) > 0;
	// 만들기 decides on the translation after the hearing; until the daemon says which models are connected it cannot
	const checking = Boolean(bilingual) && translators === null;
	const generate = async () => {
		setMessage("시작");
		const job = await runJob(
			projectId,
			"captions.generate",
			{ language, replace, ...(model ? { model } : {}) },
			(j) => setMessage(jobProgressText(j, "듣는 중")),
		);
		const r = job.result as { captions?: number; removed?: number };
		if (!r.captions) return setMessage("말소리를 찾지 못했습니다");
		const made = `자막 ${r.captions}개를 넣었습니다${r.removed ? ` (이전 자막 ${r.removed}개 지움)` : ""}`;
		if (!translate)
			return setMessage(
				bilingual
					? `${made}. 번역은 아래 명령으로 에이전트가 넣습니다`
					: `${made}. 되돌리기 한 번이면 돌아갑니다`,
			);
		const t = await runJob(
			projectId,
			"captions.translate",
			{ language: bilingual, from: language },
			(j) => setMessage(jobProgressText(j, "옮기는 중")),
		);
		const tr = t.result as { captions?: number };
		setMessage(
			`${made}. 자막 ${tr.captions ?? 0}개를 자막 ${bilingual} 트랙에 옮겼습니다`,
		);
	};
	return (
		<section
			className="studio-layers captions-panel"
			aria-label="자동 자막"
			data-testid="auto-captions"
		>
			<div className="captions-fields">
				<Select<string>
					labelClass="captions-field"
					label={<span>소스 언어</span>}
					data-testid="captions-language"
					value={language}
					onPick={setLanguage}
					options={VERSION_LANGUAGES.map((l) => [l, LANGUAGE_LABEL[l] ?? l])}
				/>
				<Select
					labelClass="captions-field"
					label={<span>듣는 모델</span>}
					data-testid="captions-model"
					value={model}
					onPick={setModel}
				>
					<option value="">기본</option>
					<ModelOptions models={models} />
				</Select>
				<BilingualCaptions
					source={language}
					value={bilingual}
					onChange={setBilingual}
					models={translators}
					projectDir={projectDir}
				/>
			</div>
			<div className="captions-footer">
				<small
					className={`captions-status ${error ? "reference-error" : "dim"}`}
					data-testid="captions-status"
					role="status"
				>
					{!error && checking ? (
						<>
							<LoaderIcon spinning inline size={12} />{" "}
						</>
					) : null}
					{error ?? (checking ? "번역 모델 확인 중" : message)}
				</small>
				<div className="captions-actions">
					<ReplaceBox
						id="captions-replace"
						value={replace}
						onChange={setReplace}
					/>
					<Button
						variant="primary"
						data-testid="captions-generate"
						icon={busy ? <LoaderIcon spinning /> : undefined}
						disabled={busy || checking}
						onClick={() => void run(generate)}
					>
						{busy ? "듣는 중" : "만들기"}
					</Button>
				</div>
			</div>
		</section>
	);
}

/** 자막 파일: the cues of an .srt / .vtt file become subtitle segments, one entry. */
function SubtitleFile({
	doc,
	editor,
}: {
	doc: VideoDocument;
	editor: DocumentEditor;
}) {
	const [replace, setReplace] = useState(false);
	const [message, setMessage] = useState("");
	const [error, setError] = useState<string | null>(null);
	const fileRef = useRef<HTMLInputElement>(null);
	const load = async (files: FileList | null) => {
		const file = files?.[0];
		if (!file) return;
		setError(null);
		const cues = parseSrt(await file.text());
		if (cues.length === 0) {
			setError(`${file.name}: 읽을 수 있는 자막이 없습니다`);
			return;
		}
		const plan = captionCommands(doc, cues, { replace, newId });
		const done = await editor.apply(plan.commands, "자막 파일 가져오기");
		if (done)
			setMessage(
				`${file.name}: 자막 ${plan.segmentIds.length}개를 넣었습니다${plan.removed.length ? ` (이전 자막 ${plan.removed.length}개 지움)` : ""}`,
			);
	};
	return (
		<section
			className="studio-layers captions-panel"
			aria-label="자막 파일"
			data-testid="subtitle-file"
		>
			<div className="captions-fields">
				<ReplaceBox
					id="subtitle-file-replace"
					value={replace}
					onChange={setReplace}
				/>
				<FileInput
					ref={fileRef}
					accept=".srt,.vtt,text/vtt,application/x-subrip"
					data-testid="subtitle-file-input"
					onFiles={load}
				/>
				<Button
					data-testid="subtitle-file-pick"
					onClick={() => fileRef.current?.click()}
				>
					파일 고르기
				</Button>
				<small
					className={error ? "reference-error" : "dim"}
					data-testid="subtitle-file-status"
					role="status"
				>
					{error ?? message}
				</small>
			</div>
		</section>
	);
}

interface CardContext {
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	selection: Selection;
	playback: Playback;
}

/** What a card puts at the playhead: the commands, the span they fill and the segment to select after +. */
interface CardPlan {
	commands: CommandJson[];
	from_us: number;
	to_us: number;
	select: string;
}

interface CardItem {
	id: string;
	label: string;
	face: ReactNode;
	plan: CardPlan;
}

/**
 * The two actions of a 글자 효과, 글자 조합 or 내 프리셋 card (CapCut식 동작): a click shows a 카드 미리보기 of what
 * + would put at the playhead (a dry run, no edit; a second click ends it), + puts it there as one entry and selects
 * it. Neither touches the selected text.
 */
function useCard(c: CardContext) {
	const shown = useStore(cardPreview);
	const [error, setError] = useState<string | null>(null);
	// leaving the panel ends its preview
	useEffect(() => () => cardPreview.set(null), []);
	const preview = async (key: string, label: string, plan: CardPlan) => {
		if (cardPreview.get()?.key === key) {
			cardPreview.set(null);
			return;
		}
		setError(null);
		try {
			const r = await daemon.dryRun(c.projectId, plan.commands);
			cardPreview.set({
				key,
				label,
				base: c.doc,
				doc: r.doc,
				table: r.table,
				fonts: r.fonts,
				from_us: plan.from_us,
				to_us: plan.to_us,
			});
		} catch (e) {
			setError(errorMessage(e));
		}
	};
	const insert = async (label: string, plan: CardPlan) => {
		cardPreview.set(null);
		const done = await c.editor.apply(plan.commands, label);
		if (done) c.selection.select(plan.select);
	};
	return { shown: shown?.key, error, preview, insert };
}

/** A new 글자 with a look at the playhead (a 글자 효과 or 내 프리셋 card). */
function lookPlan(
	doc: VideoDocument,
	from: number,
	look: { readonly [field: string]: Json },
	presetId: string,
): CardPlan {
	const { commands, segmentId } = addText(doc, from, { look, presetId });
	const placed = commands.find((x) => x.type === "segment.insert")?.params as
		| { at_us?: number; duration_us?: number }
		| undefined;
	const at = placed?.at_us ?? from;
	return {
		commands,
		from_us: at,
		to_us: at + (placed?.duration_us ?? TEXT_DEFAULT_US),
		select: segmentId,
	};
}

/**
 * A card: the face previews, + puts it at the playhead, × (when given) removes it. `plan` is what + sends, made once
 * per document and playhead by the list so its new ids stay put: a CapCut draft project is asked about this very
 * batch and + sends it (#1534).
 */
function Card({
	testId,
	label,
	on,
	face,
	plan,
	onPreview,
	onInsert,
	onRemove,
}: Omit<CardItem, "id"> & {
	testId: string;
	on: boolean;
	onPreview(): void;
	onInsert(): void;
	onRemove?: () => void;
}) {
	const checks = useDraftChecks({ add: plan.commands });
	return (
		<li className="text-look-item">
			<button
				type="button"
				className={`text-card${on ? " is-on" : ""}`}
				data-testid={testId}
				aria-pressed={on}
				title={`${label}: 눌러서 미리보기`}
				onClick={onPreview}
			>
				{face}
				<span className="text-card-name">{label}</span>
			</button>
			<button
				type="button"
				className="text-look-add"
				data-testid={`${testId}-add`}
				aria-label={`${label} 넣기`}
				{...dimmedProps(checks.refusal("add"), `${label}: 재생 헤드에 넣기`)}
				onClick={() => {
					if (!checks.blocked("add")) onInsert();
				}}
			>
				<PlusIcon size={14} />
			</button>
			{onRemove ? (
				<button
					type="button"
					className="text-look-remove"
					data-testid={`${testId}-remove`}
					aria-label={`${label} 지우기`}
					title={`${label} 지우기`}
					onClick={onRemove}
				>
					<CloseIcon size={12} />
				</button>
			) : null}
		</li>
	);
}

/** The cards of one `kind` (글자 효과, 내 프리셋, 글자 조합), under what the list says above them. */
function CardList({
	kind,
	testId,
	cardId,
	cards,
	error,
	onRemove,
	children,
	...c
}: CardContext & {
	kind: string;
	testId: string;
	/** The cards' test ids and preview keys start with it. */
	cardId: string;
	cards: readonly CardItem[];
	error?: string | null;
	onRemove?: (id: string) => void;
	children?: ReactNode;
}) {
	const card = useCard(c);
	const failure = error ?? card.error;
	return (
		<section
			className="studio-layers text-panel"
			aria-label={kind}
			data-testid={testId}
		>
			{children}
			{failure ? (
				<small className="reference-error" role="status">
					{failure}
				</small>
			) : null}
			<ul className="text-cards">
				{cards.map(({ id, ...item }) => {
					const key = `${cardId}-${id}`;
					return (
						<Card
							{...item}
							key={id}
							testId={key}
							on={card.shown === key}
							onPreview={() =>
								void card.preview(key, `${kind} ${item.label}`, item.plan)
							}
							onInsert={() => void card.insert(`${kind} 넣기`, item.plan)}
							onRemove={onRemove && (() => onRemove(id))}
						/>
					);
				})}
			</ul>
		</section>
	);
}

/** The card of a saved look: "Aa" in it, and a new 글자 with it. */
const lookCard = (
	doc: VideoDocument,
	from: number,
	p: Pick<MyPreset, "id" | "label" | "props">,
): CardItem => ({
	id: p.id,
	label: p.label,
	face: (
		<span
			className="text-card-face text-look-face"
			data-backdrop={lookBackdrop(p.props)}
		>
			<span style={lookStyle(p.props)}>Aa</span>
		</span>
	),
	plan: lookPlan(doc, from, p.props, p.id),
});

/** 글자 효과: the effect presets as cards. */
function TextEffects(c: CardContext) {
	const { time_us } = useStore(c.playback.store);
	return (
		<CardList
			{...c}
			kind="글자 효과"
			testId="text-effects"
			cardId="text-effect"
			cards={TEXT_EFFECT_PRESETS.map((p) =>
				lookCard(c.doc, time_us, findPreset(p.id, c.doc) ?? p),
			)}
		/>
	);
}

/** 내 프리셋: the looks the person saved (the inspector's "내 프리셋으로 저장"). */
function MyPresets(c: CardContext) {
	const version = useStore(myPresetsVersion);
	const [presets, setPresets] = useState<MyPreset[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const load = useCallback(() => {
		daemon.myPresets().then(
			(p) => {
				setPresets(p);
				setError(null);
			},
			(e) => setError(errorMessage(e)),
		);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal that a preset was saved elsewhere
	useEffect(load, [load, version]);
	const { time_us } = useStore(c.playback.store);
	const cards = useMemo(
		() => (presets ?? []).map((p) => lookCard(c.doc, time_us, p)),
		[presets, c.doc, time_us],
	);
	return (
		<CardList
			{...c}
			kind="내 프리셋"
			testId="my-presets"
			cardId="my-preset"
			cards={cards}
			error={error}
			onRemove={(id) =>
				void daemon.removeMyPreset(id).then(
					(left) => {
						setPresets(left);
						myPresetsVersion.set((v) => v + 1);
					},
					(e) => setError(errorMessage(e)),
				)
			}
		>
			{presets?.length === 0 ? (
				<small className="dim text-panel-hint" data-testid="my-presets-empty">
					저장한 프리셋이 없습니다
				</small>
			) : null}
		</CardList>
	);
}

/** 글자 조합: each combo as a card with its texts stacked. */
function TextCombos(c: CardContext) {
	const { time_us } = useStore(c.playback.store);
	const cards = useMemo(
		() =>
			TEXT_COMBOS.map((combo): CardItem => {
				const command = insertCombo(c.doc, combo.id, time_us);
				const p = command.params as { at_us: number; segment_ids: string[] };
				return {
					id: combo.id,
					label: combo.label,
					face: (
						<span
							className="text-card-face text-combo-face"
							data-backdrop={lookBackdrop(
								...combo.layers.map((l) => ({ ...l.props })),
							)}
						>
							{combo.layers.map((l) => (
								<span
									key={l.text}
									style={lookStyle({ ...l.props })}
									className="text-combo-line"
								>
									{l.text}
								</span>
							))}
						</span>
					),
					plan: {
						commands: [command],
						from_us: p.at_us,
						to_us: p.at_us + combo.duration_us,
						select: p.segment_ids[0] ?? "",
					},
				};
			}),
		[c.doc, time_us],
	);
	return (
		<CardList
			{...c}
			kind="글자 조합"
			testId="text-combos"
			cardId="text-combo"
			cards={cards}
		/>
	);
}

/**
 * 이중 언어 자막: a list, 없음 first (CapCut식 동작), of the languages the subtitles can also show in, on a
 * `자막 <language>` track. Picking one makes 만들기 run captions.translate after captions.generate when a translation
 * model is connected; with none (the default: Fishcut registers no translation provider) the panel says so as the real
 * state and shows the CLI lines the person's agent runs (.agents/skills/fishcut/references/bilingual-subtitles.md).
 */
function BilingualCaptions({
	source,
	value,
	onChange,
	models,
	projectDir,
}: {
	source: string;
	value: string;
	onChange(language: string): void;
	models: ModelSummary[] | null;
	projectDir?: string | undefined;
}) {
	const cli = useCli();
	const project = projectDir ? `--project '${projectDir}' ` : "";
	const choices = [
		{ tag: "", label: "없음" },
		...TRANSLATION_LANGUAGES.filter((l) => l.tag !== source),
	];
	return (
		<div className="captions-bilingual" data-testid="bilingual-captions">
			<b id="bilingual-title">이중 언어 자막</b>
			<RadioGroup
				className="bilingual-list"
				aria-labelledby="bilingual-title"
				value={value}
				onValueChange={onChange}
			>
				{choices.map((l) => (
					<label key={l.tag || "none"} className="bilingual-choice">
						<Radio
							value={l.tag}
							data-testid={`bilingual-language-${l.tag || "none"}`}
						/>
						<span className="bilingual-name">{l.label}</span>
					</label>
				))}
			</RadioGroup>
			{value && models !== null && models.length === 0 ? (
				<div className="bilingual-agent" data-testid="bilingual-no-model">
					<small role="status">번역 모델이 연결되지 않았습니다</small>
					<small className="dim">에이전트 명령</small>
					<pre className="mono" data-testid="bilingual-cli">
						{[
							cli.command(`${project}captions cues --json`),
							cli.command(
								`${project}captions add-translation --lang ${value} < translated.json`,
							),
						].join("\n")}
					</pre>
					{cli.menuNote ? <small className="dim">{cli.menuNote}</small> : null}
				</div>
			) : null}
		</div>
	);
}

export function TextPanel({
	subtitle,
	category,
	projectId,
	doc,
	editor,
	onAdd,
	selection,
	playback,
	projectDir,
}: TextPanelProps) {
	const pick = { projectId, doc, editor, selection, playback };
	if (category === "auto")
		return (
			<AutoCaptions projectId={projectId} doc={doc} projectDir={projectDir} />
		);
	if (category === "file") return <SubtitleFile doc={doc} editor={editor} />;
	if (category === "mine") return <MyPresets {...pick} />;
	if (category === "effects") return <TextEffects {...pick} />;
	if (category === "combos") return <TextCombos {...pick} />;
	return (
		<AddCard subtitle={subtitle} onAdd={onAdd} doc={doc} playback={playback} />
	);
}
