// A picture segment's (video, image) sub-tabs besides 기본's 변형 and 혼합, CapCut식 (#1169, apps/web/README.md "속성"):
//   기본: 영상 처리 (손떨림 보정, 노이즈 감소, 광학 흐름, 깜박임 제거), AI 영상 편집 kinds (on when a provider serves
//         them), 모션 블러 and 배경 채우기, in the CapCut식 order
//   배경 제거: 자동 배경 제거 (a job, macOS Vision), 사용자 지정 삭제 (not built), 크로마 키
//   마스크: the shape cards (브러시 and 펜 not built), then position, size, rotation, feather, round, invert, letters
//   인물 보정: the AI 영상 편집 kind `retouch` (on when a provider serves it)
// A pick or a typed value is one command, a slider drag one gesture, and a field with keyframes takes a keyframe at
// the playhead (the ◆ beside it). The jobs make a new asset and swap it in as one history entry.
import type { Asset, Segment, VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	BACKDROP_LABELS,
	BACKDROPS,
	CHROMA_DEFAULTS,
	MASK_DEFAULT_SIZE,
	type MaskShape,
} from "@fishcut/core/kinds";
import { averageSpeed, hasSpeedCurve, propAt } from "@fishcut/core/planner";
import {
	AI_EDITS,
	type AiEditId,
	VIDEO_EDIT_LABELS,
	VIDEO_PROCESSES,
	type VideoProcessId,
} from "@fishcut/core/protocol/video-edits";
import { type ReactNode, useEffect, useState } from "react";
import {
	type DocumentEditor,
	DraftButton,
	DraftSelect,
	dimmedProps,
	localTime,
	lookCommand,
	lookValue,
	MASK_CARDS,
	maskShapeCommand,
	resetLook,
	toggleKeyframe,
	useDraftCheck,
	useDraftChecks,
} from "@/features/edit";
import { daemon, type ModelSummary, runJob } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { str } from "@/shared/lib/json-value.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	Button,
	LoaderIcon,
	MaskBandIcon,
	MaskBrushIcon,
	MaskCircleIcon,
	MaskHeartIcon,
	MaskPenIcon,
	MaskRectangleIcon,
	MaskSplitIcon,
	MaskStarIcon,
	MaskTextIcon,
	NoneIcon,
	Radio,
	RadioGroup,
	Switch,
} from "@/shared/ui";
import { ColorPicker } from "./ColorPicker.tsx";
import { KeyframeNav } from "./KeyframeNav.tsx";
import { Section, SectionReset } from "./Section.tsx";
import { SliderRow } from "./SliderRow.tsx";

interface LookProps {
	doc: VideoDocument;
	segment: Segment;
	asset: Asset | undefined;
	editor: DocumentEditor;
	/** Playhead, µs on the timeline. */
	timeUs: number;
	/** Moves the playhead (the < and > of a keyframe group). */
	onSeek: (us: number) => void;
}

/** A share of something in percent, 0 to 100. */
const SHARE = {
	unit: "%",
	factor: 100,
	span: { min: 0, max: 100, step: 1 },
	min: 0,
	max: 1,
	fallback: 0,
};
const PLACE = {
	...SHARE,
	span: { min: -100, max: 100, step: 1, origin: 0 },
	min: -1,
};
const SIZE = {
	...SHARE,
	span: { min: 1, max: 200, step: 1 },
	min: 0.01,
	max: 4,
	fallback: MASK_DEFAULT_SIZE,
};

/**
 * How a look field reads: shown = stored x factor in `unit`, the slider span in shown units, stored limits, and the
 * stored value when the field is absent (`fallback`, the kinds' documented defaults).
 */
const SHOWN = {
	mask_x: { ...PLACE, label: "위치 X" },
	mask_y: { ...PLACE, label: "위치 Y" },
	mask_width: { ...SIZE, label: "너비" },
	mask_height: { ...SIZE, label: "높이" },
	mask_rotation: {
		label: "회전",
		unit: "°",
		factor: 1,
		span: { min: -180, max: 180, step: 1, origin: 0 },
		min: -36000,
		max: 36000,
		fallback: 0,
	},
	mask_feather: { ...SHARE, label: "페더" },
	mask_round: { ...SHARE, label: "둥근 모서리" },
	chroma_strength: {
		...SHARE,
		label: "세기",
		fallback: CHROMA_DEFAULTS.strength,
	},
	chroma_edge: { ...SHARE, label: "가장자리", fallback: CHROMA_DEFAULTS.edge },
	motion_blur: { ...SHARE, label: "세기" },
	backdrop_blur: { ...SHARE, label: "흐림", fallback: 0.5 },
};

const round6 = (v: number) => Number(v.toFixed(6));

/** One whole-width slider row of a look field: label and ◆ over a slider and its number field. */
function LookSlider({
	field,
	p,
	keyframes = true,
}: {
	field: keyof typeof SHOWN;
	p: LookProps;
	keyframes?: boolean;
}) {
	const { doc, segment, editor, timeUs, onSeek } = p;
	const s = SHOWN[field];
	const t = localTime(doc, segment, timeUs);
	const stored = propAt(segment, field, t ?? 0, s.fallback);
	return (
		<SliderRow
			editor={editor}
			segment={segment}
			name={field}
			label={s.label}
			stored={stored}
			shown={round6(stored * s.factor)}
			step={s.span.step}
			unit={s.unit}
			span={s.span}
			commandsAt={(shown) =>
				lookValue(
					doc,
					segment,
					field,
					round6(Math.min(s.max, Math.max(s.min, shown / s.factor))),
					timeUs,
				)
			}
			tools={
				keyframes ? (
					<KeyframeNav
						doc={doc}
						segment={segment}
						editor={editor}
						fields={[field]}
						t={t}
						toggle={toggleKeyframe(doc, segment, field, timeUs, stored)}
						testId={`kf-${field}`}
						onSeek={onSeek}
					/>
				) : undefined
			}
		/>
	);
}

/** A section header's 초기화 of one look (`off`: nothing is set). */
const resetTool = (
	{ editor, segment }: LookProps,
	what: Parameters<typeof resetLook>[1],
	name: string,
	off: boolean,
) => (
	<SectionReset
		editor={editor}
		commands={resetLook(segment, what)}
		testId={`reset-${what}`}
		name={name}
		disabled={off}
	/>
);

const isVideo = ({ asset, segment }: LookProps) =>
	asset?.kind === "video" && segment.source !== undefined;

interface ServedModels {
	readonly models: readonly ModelSummary[];
	/** Why the list could not be read; null while loading and once it was read. */
	readonly problem: string | null;
}

/** The models of a capability the daemon knows and this machine can run, or why the list could not be read. */
export const servedModels = (
	read: Promise<readonly ModelSummary[]>,
): Promise<ServedModels> =>
	read.then(
		(m) => ({
			models: m.filter((x) => x.state !== "unsupported"),
			problem: null,
		}),
		(e) => ({
			models: [],
			problem: `공급자 목록을 읽지 못했습니다: ${errorMessage(e)}`,
		}),
	);

function useModels(capability: string): ServedModels {
	const [served, setServed] = useState<ServedModels>({
		models: [],
		problem: null,
	});
	useEffect(
		() => whileLive(servedModels(daemon.models(capability)), setServed),
		[capability],
	);
	return served;
}

/** A job button with its progress and error under it. */
function JobButton({
	testId,
	label,
	type,
	params,
	editor,
	disabled,
	reason,
}: {
	testId: string;
	label: string;
	type: string;
	params: { [key: string]: Json };
	editor: DocumentEditor;
	disabled?: boolean;
	reason?: string;
}) {
	const [state, setState] = useState<{ busy: boolean; note: string }>({
		busy: false,
		note: "",
	});
	return (
		<span className="look-job">
			<Button
				className="look-apply"
				data-testid={testId}
				icon={state.busy ? <LoaderIcon spinning /> : undefined}
				disabled={disabled || state.busy}
				title={reason}
				onClick={() => {
					setState({ busy: true, note: "시작하는 중" });
					runJob(editor.projectId, type, params, (j) =>
						setState({
							busy: true,
							note: `${Math.round(j.progress * 100)}% ${j.message ?? ""}`.trim(),
						}),
					)
						.then(() => setState({ busy: false, note: "적용됨" }))
						.catch((error: unknown) =>
							setState({
								busy: false,
								note: errorMessage(error),
							}),
						);
				}}
			>
				{state.busy ? "처리 중" : label}
			</Button>
			{state.note || reason ? (
				<span className="look-note" data-testid={`${testId}-note`}>
					{state.note || reason}
				</span>
			) : null}
		</span>
	);
}

/** 기본: the 영상 처리 rows, the AI 영상 편집 rows, 모션 블러 and 배경 채우기, CapCut식 order. */
export function BasicLook(p: LookProps) {
	const { doc, segment, editor } = p;
	const video = isVideo(p);
	const { models: aiModels, problem: aiProblem } = useModels("video_ai_edit");
	const served = (id: AiEditId) => aiModels.some((m) => m.edits?.includes(id));
	const opticalFlowReason =
		averageSpeed(segment) >= 1
			? "느리게 한 조각(속도 1 미만)에서만 사이 프레임을 만듭니다"
			: hasSpeedCurve(segment)
				? "일정한 속도로 느리게 한 조각에서만 사이 프레임을 만듭니다. 이 조각에는 속도 곡선이 있습니다."
				: undefined;
	const processRow = (id: VideoProcessId) => {
		const proc = VIDEO_PROCESSES.find((x) => x.id === id);
		if (!proc || !video) return null;
		const reason = proc.slowed ? opticalFlowReason : undefined;
		return (
			<Section key={id} title={proc.label} testId={`look-process-${id}`} closed>
				<p className="look-help">
					{VIDEO_EDIT_LABELS.process}: 원본 구간을 처리한 새 영상으로
					바꿉니다(기록 한 칸, 되돌리기로 원래대로).
				</p>
				<JobButton
					testId={`process-${id}`}
					label="적용"
					type="video.process"
					params={{ segment_id: segment.id, process: id }}
					editor={editor}
					disabled={reason !== undefined}
					{...(reason ? { reason } : {})}
				/>
			</Section>
		);
	};
	const aiRow = (id: AiEditId) => {
		const edit = AI_EDITS.find((e) => e.id === id);
		if (!edit || !video) return null;
		const on = served(id);
		return (
			<Section key={id} title={edit.label} testId={`look-ai-${id}`} closed>
				<JobButton
					testId={`ai-${id}`}
					label="적용"
					type="video.ai_edit"
					params={{ segment_id: segment.id, edit: id }}
					editor={editor}
					disabled={!on}
					{...(on ? {} : { reason: aiProblem ?? "등록된 공급자가 없습니다" })}
				/>
			</Section>
		);
	};
	const backdrop = str(segment.props.backdrop, "");
	const images = doc.assets.filter((m) => m.kind === "image");
	/** What a 배경 채우기 chip sends. */
	const backdropCommands = (b: string) =>
		lookCommand(segment, {
			backdrop: b || null,
			...(b === "image" && typeof segment.props.backdrop_asset !== "string"
				? { backdrop_asset: images[0]?.id ?? null }
				: {}),
		});
	// every chip is asked about, as a short menu is; a refused chip is dimmed with its reason (#1534)
	const backdropChecks = useDraftChecks(
		Object.fromEntries(
			["", ...BACKDROPS].map((b) => [
				b || "none",
				b === backdrop ? null : backdropCommands(b),
			]),
		),
	);
	return (
		<>
			{processRow("stabilize")}
			{aiRow("enhance")}
			{processRow("denoise")}
			{processRow("optical_flow")}
			{aiRow("ai_erase")}
			{aiRow("ai_expand")}
			{aiRow("ai_remix")}
			{aiRow("gaze")}
			{aiRow("lip_sync")}
			{aiRow("relight")}
			{aiRow("auto_reframe")}
			{processRow("deflicker")}
			{aiRow("ai_motion")}
			{aiRow("camera_tracking")}
			<Section
				title="모션 블러"
				testId="look-motion-blur"
				tools={resetTool(
					p,
					"motion",
					"모션 블러",
					!Object.hasOwn(segment.props, "motion_blur") &&
						!segment.keyframes?.motion_blur?.length,
				)}
			>
				<dl className="insp-group">
					<LookSlider field="motion_blur" p={p} />
				</dl>
			</Section>
			<Section
				title="배경 채우기"
				testId="look-backdrop"
				tools={resetTool(p, "backdrop", "배경 채우기", backdrop === "")}
			>
				<RadioGroup
					look="chip"
					className="look-chips"
					aria-label="배경 채우기"
					value={backdrop}
					onValueChange={(b: string) =>
						void editor.apply(backdropCommands(b), "배경 채우기")
					}
				>
					{["", ...BACKDROPS].map((b) => (
						<Radio
							look="chip"
							key={b || "none"}
							value={b}
							data-testid={`backdrop-${b || "none"}`}
							disabled={b === "image" && images.length === 0}
							title={
								b === "image" && images.length === 0
									? "미디어에 사진을 먼저 가져오세요"
									: undefined
							}
							{...dimmedProps(backdropChecks.refusal(b || "none"))}
						>
							{b === ""
								? "없음"
								: BACKDROP_LABELS[b as (typeof BACKDROPS)[number]]}
						</Radio>
					))}
				</RadioGroup>
				{backdrop === "color" ? (
					<div className="look-line">
						<span>색</span>
						<ColorPicker
							name="backdrop"
							label="배경 채우기 색"
							value={str(segment.props.backdrop_color, "#000000")}
							onPick={(hex) =>
								void editor.apply(
									lookCommand(segment, { backdrop_color: hex }),
									"배경 채우기 색",
								)
							}
							asks={(hex) => lookCommand(segment, { backdrop_color: hex })}
						/>
					</div>
				) : null}
				{backdrop === "blur" ? (
					<dl className="insp-group">
						<LookSlider field="backdrop_blur" p={p} keyframes={false} />
					</dl>
				) : null}
				{backdrop === "image" ? (
					<label className="look-line" htmlFor="fld-backdrop_asset">
						<span>사진</span>
						<DraftSelect
							id="fld-backdrop_asset"
							data-testid="backdrop-image-select"
							value={str(segment.props.backdrop_asset, "")}
							choices={images.map((m) => m.id)}
							labelOf={(id) => {
								const m = images.find((x) => x.id === id);
								return m?.name ?? m?.source?.path.split("/").at(-1) ?? id;
							}}
							commandsOf={(id) => lookCommand(segment, { backdrop_asset: id })}
							onPick={(id) =>
								void editor.apply(
									lookCommand(segment, { backdrop_asset: id }),
									"배경 채우기 사진",
								)
							}
						/>
					</label>
				) : null}
			</Section>
		</>
	);
}

/** 배경 제거: 자동 배경 제거 (job), 사용자 지정 삭제 (not built), 크로마 키. */
export function BackgroundLook(p: LookProps) {
	const { segment, editor } = p;
	const video = isVideo(p);
	const { models: removers, problem } = useModels("background_removal");
	const color = str(segment.props.chroma_color, undefined);
	const setColor = (hex: string) =>
		void editor.apply(
			lookCommand(segment, { chroma_color: hex }),
			"크로마 키 색",
		);
	return (
		<>
			<Section title="자동 배경 제거" testId="look-auto-remove">
				<p className="look-help">
					사람이나 주된 물체만 남기고 배경을 투명하게 한 새 영상으로 바꿉니다
					{removers[0] ? ` (${removers[0].label})` : ""}. 기록 한 칸입니다.
				</p>
				<JobButton
					testId="auto-remove"
					label="배경 지우기"
					type="video.remove_background"
					params={{ segment_id: segment.id }}
					editor={editor}
					disabled={!video || removers.length === 0}
					{...(!video
						? { reason: "영상 조각에서만 됩니다" }
						: removers.length === 0
							? {
									reason:
										problem ?? "이 기기에 자동 배경 제거 공급자가 없습니다",
								}
							: {})}
				/>
			</Section>
			<Section title="사용자 지정 삭제" testId="look-custom-remove" closed>
				<p className="look-help" data-testid="custom-remove-note">
					지울 곳을 미리보기 위에 칠하는 도구가 아직 없어 만들지 않았습니다.
					자동 배경 제거나 크로마 키를 쓰세요.
				</p>
			</Section>
			<Section
				title="크로마 키"
				testId="look-chroma"
				tools={resetTool(p, "chroma", "크로마 키", color === undefined)}
			>
				<div className="look-line">
					<span>색</span>
					<ColorPicker
						name="chroma"
						label="크로마 키 색"
						// no colour yet: an empty chip, so the first pick (green too) turns the key on
						value={color ?? ""}
						onPick={setColor}
						asks={(hex) => lookCommand(segment, { chroma_color: hex })}
					/>
				</div>
				{color !== undefined ? (
					<dl className="insp-group">
						<LookSlider field="chroma_strength" p={p} />
						<LookSlider field="chroma_edge" p={p} />
					</dl>
				) : null}
			</Section>
		</>
	);
}

/** A mask card's picture: a Lucide icon of the shape. */
const MASK_ICON: { [id: string]: ReactNode } = {
	split: <MaskSplitIcon size={26} />,
	band: <MaskBandIcon size={26} />,
	circle: <MaskCircleIcon size={26} />,
	rectangle: <MaskRectangleIcon size={26} />,
	star: <MaskStarIcon size={26} />,
	heart: <MaskHeartIcon size={26} />,
	text: <MaskTextIcon size={26} />,
	brush: <MaskBrushIcon size={26} />,
	pen: <MaskPenIcon size={26} />,
};

/** 마스크: shape cards, then the mask's own placement and edge. */
export function MaskLook(p: LookProps) {
	const { segment, editor } = p;
	const shape = str(segment.props.mask, undefined) as MaskShape | undefined;
	const invert = segment.props.mask_invert === true;
	const maskText = str(segment.props.mask_text, "텍스트");
	// asked as the field would send them: the other side of 반전, and the mask text with one more letter (#1534)
	const invertCheck = useDraftCheck(
		shape === undefined ? null : lookCommand(segment, { mask_invert: !invert }),
	);
	const textCheck = useDraftCheck(
		shape === "text"
			? lookCommand(segment, { mask_text: `${maskText}가` })
			: null,
	);
	return (
		<Section
			title="마스크"
			testId="look-mask"
			tools={resetTool(p, "mask", "마스크", shape === undefined)}
		>
			<fieldset className="anim-grid look-mask-grid" aria-label="마스크 모양">
				<DraftButton
					className={`anim-card${shape === undefined ? " is-on" : ""}`}
					data-testid="mask-none"
					aria-pressed={shape === undefined}
					commands={
						shape === undefined ? null : maskShapeCommand(segment, null)
					}
					onPress={() =>
						void editor.apply(maskShapeCommand(segment, null), "마스크")
					}
				>
					<span className="anim-thumb" aria-hidden="true">
						<NoneIcon size={22} />
					</span>
					<span className="anim-name">없음</span>
				</DraftButton>
				{MASK_CARDS.map((c) => (
					<DraftButton
						key={c.id}
						className={`anim-card${shape === c.id ? " is-on" : ""}`}
						data-testid={`mask-${c.id}`}
						aria-pressed={shape === c.id}
						disabled={c.reason !== undefined}
						title={c.reason ?? c.label}
						commands={
							c.reason !== undefined || shape === c.id
								? null
								: maskShapeCommand(segment, c.id as MaskShape)
						}
						onPress={() =>
							void editor.apply(
								maskShapeCommand(segment, c.id as MaskShape),
								"마스크",
							)
						}
					>
						<span className="anim-thumb">{MASK_ICON[c.id]}</span>
						<span className="anim-name">{c.label}</span>
					</DraftButton>
				))}
			</fieldset>
			{shape !== undefined ? (
				<>
					<dl className="insp-group">
						<LookSlider field="mask_x" p={p} />
						<LookSlider field="mask_y" p={p} />
						{shape !== "split" ? (
							<>
								<LookSlider field="mask_width" p={p} />
								<LookSlider field="mask_height" p={p} />
							</>
						) : null}
						<LookSlider field="mask_rotation" p={p} />
						<LookSlider field="mask_feather" p={p} />
						{shape === "rectangle" ? (
							<LookSlider field="mask_round" p={p} />
						) : null}
					</dl>
					{shape === "text" ? (
						<label className="look-line">
							<span>글자</span>
							<input
								type="text"
								className="insp-input"
								data-testid="mask-text"
								maxLength={200}
								defaultValue={maskText}
								{...textCheck.dimmed}
								onKeyDown={(e) => {
									if (e.key === "Enter") e.currentTarget.blur();
								}}
								onBlur={(e) => {
									// the typed text is free, the asked one is a sample: dimmed only, the editor holds back
									// a batch the daemon refused (#1534)
									const v = e.currentTarget.value.trim();
									if (v && v !== segment.props.mask_text)
										void editor.apply(
											lookCommand(segment, { mask_text: v }),
											"마스크 글자",
										);
								}}
							/>
						</label>
					) : null}
					<dl className="insp-group">
						<div className="insp-row insp-switch-row">
							<dt>반전</dt>
							<dd>
								<Switch
									checked={invert}
									{...invertCheck.dimmed}
									onCheckedChange={(on) => {
										if (!invertCheck.blocked())
											void editor.apply(
												lookCommand(segment, { mask_invert: on }),
												"마스크 반전",
											);
									}}
									data-testid="mask-invert"
									aria-label="반전"
								/>
							</dd>
						</div>
					</dl>
				</>
			) : null}
		</Section>
	);
}

/** 인물 보정: the AI 영상 편집 kind `retouch`, on when a provider serves it. */
export function RetouchLook(p: LookProps) {
	const { models, problem } = useModels("video_ai_edit");
	const on = models.some((m) => m.edits?.includes("retouch"));
	return (
		<Section title="인물 보정" testId="look-retouch">
			{on ? null : (
				<p className="look-help" data-testid="retouch-note">
					{problem ?? "등록된 공급자가 없습니다"}
				</p>
			)}
			<JobButton
				testId="ai-retouch"
				label="적용"
				type="video.ai_edit"
				params={{ segment_id: p.segment.id, edit: "retouch" }}
				editor={p.editor}
				disabled={!on || !isVideo(p)}
			/>
		</Section>
	);
}
