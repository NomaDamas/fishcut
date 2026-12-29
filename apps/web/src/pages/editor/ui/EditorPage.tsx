// The editor (layout: decision #878, carried by #989; tool tabs #1146; two arrangements #2471): the unified toolbar (logo,
// project menu, name, canvas size, save state, undo/redo, the three panel fold buttons, 배치, export, settings), then
// the left area: CapCut-style
// tool tabs across its top (미디어, 오디오, 글자, 자막, 만들기 for a frame project, 레퍼런스, 잘라 낼 구간 제안, 게시, 검토) and
// the picked tool's panel under them, with its category list on the left where the tool has categories
// (shared/ui ToolTabs); the canvas with its playbar; the 속성 panel; and the timeline. 가로 puts 속성 right of the canvas
// and the timeline under all three; 세로 puts 속성 between the tools and the canvas, the canvas the full height
// (../lib/arrangement.ts). Both are one grid, so changing over moves boxes and remounts nothing. Beside the toolbar and
// the grid, at the window's right edge and its full height, the AI 작업실 slides open as a column, as in the start window
// (a drawer in a narrow window, #2498): the toolbar and the grid narrow with it, in either arrangement. The left area's,
// 속성's and the AI 작업실's widths, the tall preview's width and the timeline's height are dragged at their edges
// (shared/ui Resizer, ranges in ../lib/panes.ts, #1663). The page owns the view state of one project (mirror, playhead,
// selection, which panels show) and the edit and export features, and hands them to the widgets. Every edit is still a
// daemon command.
// Keys (none of them while a field takes the key, shared/lib keys.ts; Space also not on a button the keyboard walked to, #1852): Space play/pause, Cmd/Ctrl+Z undo,
// Shift+Cmd/Ctrl+Z (or Ctrl+Y) redo, S or Cmd/Ctrl+B split at the playhead (the right part is then selected, CapCut식),
// Q / W 왼쪽 지우기 / 오른쪽 지우기 of the selected segment at the playhead, Delete/Backspace delete the selected
// segment, Escape clears the selection, Left/Right step one frame (Shift: one second) when no visual segment is
// selected (with one selected the preview takes the arrows to nudge it). Shift+Cmd+F (Shift+Ctrl+F) puts the preview on
// the whole screen and takes it off again, Esc too (#1639); while it is full screen only Space and Left/Right work, every
// edit key waits. A file dragged from the desktop and dropped on the editor goes in at the playhead (on the timeline,
// at the time under the pointer); a drop never leaves the page.
import {
	documentDuration,
	findAsset,
	referenceAssets,
	timelineNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	frameAtUs,
	frameCount,
	frameStartUs,
	isFrameRateRenderable,
} from "@fishcut/core/planner";
import { DESKTOP_MEDIA_ACCEPT } from "@fishcut/core/protocol/media-import";
import { scriptLanguageOf } from "@fishcut/core/templates";
import {
	type CSSProperties,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { ProjectMirror } from "@/entities/project";
import {
	Clipboard,
	DocumentEditor,
	DraftChecksProvider,
	DraftVerdicts,
	decidePaste,
	replaceCommands,
	watchWindowReturns,
} from "@/features/edit";
import {
	ExportBand,
	ExportDialog,
	ExportVideo,
	exportCover,
	selectedExportParams,
} from "@/features/export-video";
import {
	isFullscreenShortcut,
	keepsWorkingInFullscreen,
	Playback,
	PreviewFullscreen,
	ReferenceView,
} from "@/features/playback";
import { Selection } from "@/features/select-segment";
import { daemon } from "@/shared/api";
import {
	editorSecondsOf,
	hashWithoutAt,
	isMac,
	keyBelongsToField,
	onEditorReopened,
	onRemoteAddress,
	useSettingsSection,
	useStore,
	useStoreValue,
	useUnsentInput,
} from "@/shared/lib";
import {
	ActionPanel,
	AppSettings,
	ArrangementIcon,
	AudioIcon,
	BackIcon,
	Button,
	CaptionIcon,
	CheckIcon,
	ClipboardIcon,
	CloseIcon,
	ContextMenu,
	ExportIcon,
	FocusScope,
	LayersIcon,
	LoaderIcon,
	MediaIcon,
	PanelBottomDashedIcon,
	PanelBottomIcon,
	PanelLeftDashedIcon,
	PanelLeftIcon,
	PanelRightDashedIcon,
	PanelRightIcon,
	PathText,
	RedoIcon,
	Resizer,
	ScissorsIcon,
	ShapeIcon,
	SkeletonScreen,
	SparklesIcon,
	TextIcon,
	ToolCategories,
	type ToolCategory,
	type ToolTab,
	ToolTabs,
	toolPanelId,
	toolTabId,
	UndoIcon,
	UploadIcon,
	usePaneSize,
	WarningIcon,
} from "@/shared/ui";
import {
	type AgentWorkspaceInput,
	AiDockColumn,
	AiDockToggle,
	hasDraft,
	useAgentActivity,
	useAiDock,
} from "@/widgets/ai-dock";
import { CutSuggestionsPanel } from "@/widgets/cuts";
import { GenerationPanel } from "@/widgets/generation";
import { type GuideAsk, GuideFields, Inspector } from "@/widgets/inspector";
import { LibrarySounds } from "@/widgets/library-sounds";
import { MediaBin } from "@/widgets/media-bin";
import { MobileEditBar } from "@/widgets/mobile-edit";
import { boundsOf, Preview, type SegmentBox } from "@/widgets/preview";
import { ProjectDetails, ProjectSettings } from "@/widgets/project-settings";
import { PublishPanel } from "@/widgets/publish";
import {
	BesideReferences,
	BesideVideoHead,
	References,
	referenceRatio,
} from "@/widgets/reference";
import { Review } from "@/widgets/review";
import { ShapePanel } from "@/widgets/shape-panel";
import { frameOf, narrationOf, ShortSteps } from "@/widgets/short-steps";
import { TextPanel } from "@/widgets/text-panel";
import {
	CropDialog,
	pasteAtPlayhead,
	runMenuAction,
	setTimelineMode,
	Timeline,
	TrimDialog,
	toggleSnap,
} from "@/widgets/timeline";
import { Transport } from "@/widgets/transport";
import { VisualSearch } from "@/widgets/visual-search";
import { ARRANGEMENT_NAMES, type Arrangement } from "../lib/arrangement.ts";
import { editKeyOf, isNativePasteChord, menuKeyOf } from "../lib/edit-keys.ts";
import {
	besideLayout,
	EDITOR_AI_PANE,
	editorAiLimits,
	PANES,
	paneVars,
	sideLimits,
	TALL_PREVIEW,
	tallPreviewLimits,
	tallPreviewWidth,
	timelineLimits,
} from "../lib/panes.ts";
import { moveRegionFocus, regionStepOf } from "../lib/regions.ts";
import { useArrangement } from "../model/use-arrangement.ts";
import {
	previewPicture,
	useEditorActions,
} from "../model/use-editor-actions.ts";
import { AudioLibraryPanel } from "./AudioLibraryPanel.tsx";
import { DraftLeftoverBand } from "./DraftLeftoverBand.tsx";
import { DraftSegmentsButton } from "./DraftSegmentsButton.tsx";
import phoneStyles from "./Phone.module.css";

export interface EditorPageProps {
	pairedWorkspace?: boolean;
	aiRequested?: boolean;
	onProjectName?(id: string, name: string): void;
	projectId: string;
	/** 모든 영상 */
	onBack(): void;
	/** 홈 (새 영상) */
	onHome(): void;
	/** 영상 분석, on the conversation about one of this video's 출처 (#2542). */
	onAnalysis?(projectId: string): void;
	/** 「영상 분석에서 열기」 of the 레퍼런스 panel (#2543): the analysis of a video link. Absent where none can be started. */
	onAnalyse?(url: string): Promise<void>;
	/** This editor has a dashboard window or tab of its own to go back to (the desktop app, a browser tab opened from one). */
	hasDashboard?: boolean;
}

/** The tools of the left area's tabs, in tab order (#1146; 만들기 shows only for a frame project). */
type Tool =
	| "media"
	| "audio"
	| "text"
	| "subtitle"
	| "shape"
	| "make"
	| "reference"
	| "cuts"
	| "publish"
	| "review";

/**
 * The category list on the left of a tool's panel, for the tools that have one (CapCut-style, #1146). The first is
 * where the tool opens unless OPENS_ON names another. Rows that add a tool's CapCut-style panels (import, captions, music) add categories here and
 * pick the content by `category` in that tool's ToolPanel.
 */
const CATEGORIES: { [tool in Tool]?: ToolCategory<string>[] } = {
	media: [
		{ id: "import", label: "가져오기", testId: "category-media-import" },
		{
			id: "image-generation",
			label: "AI 이미지",
			testId: "category-media-image-generation",
		},
		{
			id: "video-generation",
			label: "AI 영상",
			testId: "category-media-video-generation",
		},
		// 사진과 영상 검색 (#1260): free photos, illustrations and stock video from the search sources
		{ id: "search", label: "검색", testId: "category-media-search" },
	],
	// the 오디오 tool's library categories (#1144): the shared library's music and sound effects, and the starred ones
	audio: [
		{ id: "import", label: "가져오기", testId: "category-audio-import" },
		{
			id: "audio-generation",
			label: "AI 음성",
			testId: "category-audio-generation",
		},
		{ id: "favorites", label: "즐겨찾기", testId: "category-audio-favorites" },
		{ id: "music", label: "음악", testId: "category-audio-music" },
		{ id: "sfx", label: "효과음", testId: "category-audio-sfx" },
	],
	// the CapCut식 글자 메뉴 (#1143): 자동 자막 and 자막 파일 are in both tools, as CapCut has them in both menus
	text: [
		{ id: "add", label: "글자 더하기", testId: "category-text-add" },
		{ id: "mine", label: "내 프리셋", testId: "category-text-mine" },
		{ id: "effects", label: "글자 효과", testId: "category-text-effects" },
		{ id: "combos", label: "글자 조합", testId: "category-text-combos" },
		{ id: "auto", label: "자동 자막", testId: "category-text-auto" },
		{ id: "file", label: "자막 파일", testId: "category-text-file" },
	],
	subtitle: [
		{ id: "add", label: "자막 더하기", testId: "category-subtitle-add" },
		{ id: "auto", label: "자동 자막", testId: "category-subtitle-auto" },
		{ id: "file", label: "자막 파일", testId: "category-subtitle-file" },
	],
	shape: [{ id: "add", label: "도형 더하기", testId: "category-shape-add" }],
};

/** Where a tool opens when it is not its first category (CapCut식: 오디오 opens on 음악, #1144). */
const OPENS_ON: { [tool in Tool]?: string } = { audio: "music" };

const TOOL_NAMES: { [tool in Tool]: string } = {
	media: "미디어",
	audio: "오디오",
	text: "글자",
	subtitle: "자막",
	shape: "도형",
	make: "만들기",
	reference: "레퍼런스",
	cuts: "잘라 낼 구간 제안",
	publish: "게시",
	review: "검토",
};

/** One tool's panel under the tabs: its category list (if any) on the left and the content on the right. */
function ToolPanel({
	tool,
	shown,
	category,
	onCategory,
	children,
}: {
	tool: Tool;
	shown: Tool;
	category?: string;
	onCategory?(tool: Tool, category: string): void;
	children: ReactNode;
}) {
	// a list of one category is not drawn: its width goes to the content (CapCut식, #1737)
	const all = CATEGORIES[tool];
	const categories = all && all.length > 1 ? all : undefined;
	return (
		<div
			className={`workspace-panel${categories ? " has-categories" : ""}`}
			role="tabpanel"
			id={toolPanelId(tool)}
			aria-labelledby={toolTabId(tool)}
			aria-hidden={shown !== tool}
			tabIndex={-1}
			hidden={shown !== tool}
		>
			{categories && category && onCategory ? (
				<ToolCategories
					tool={TOOL_NAMES[tool]}
					categories={categories}
					selected={category}
					onSelect={(id) => onCategory(tool, id)}
				/>
			) : null}
			<div className="tool-content" data-category={category}>
				{children}
			</div>
		</div>
	);
}

const NO_DRAG = { count: 0, width: null };

/** Who made the last history entry, when it was not the person at this screen. */
const ACTOR: { [actor: string]: string } = { ai: "AI", system: "시스템" };

/** The panels the 편집기 배치 buttons fold, named by those buttons' aria-controls (#1700). */
const PANEL_IDS = {
	left: "editor-left-panel",
	right: "editor-right-panel",
	timeline: "editor-timeline-panel",
} as const;

export function EditorPage({
	pairedWorkspace = false,
	aiRequested = false,
	onProjectName,
	projectId,
	onBack,
	onHome,
	onAnalysis,
	onAnalyse,
	hasDashboard = false,
}: EditorPageProps) {
	const [aiInputs, setAiInputs] = useState(
		new Map<string | undefined, AgentWorkspaceInput>(),
	);
	useUnsentInput(hasDraft(aiInputs));
	const aiActivity = useAgentActivity();
	const mirror = useMemo(() => new ProjectMirror(projectId), [projectId]);
	const playback = useMemo(() => new Playback(), []);
	/** 전체 화면 미리보기 (#1639): the preview area is attached by the Preview; the playbar's button and the key ask it. */
	const fullscreen = useMemo(() => new PreviewFullscreen(), []);
	/** 같이 보기 (#2543, #2991): the references beside the preview, run by the same playback. */
	const together = useMemo(() => new ReferenceView(playback), [playback]);
	const placed = useStoreValue(together.store, (v) => v.placed);
	const isFullscreen = useStore(fullscreen.active);
	useEffect(() => together.rest(isFullscreen), [together, isFullscreen]);
	// the settings screen (Cmd+, or the app menu) opens outside the preview area, so full screen ends first
	const appSettingsOpen = useSettingsSection() !== null;
	useEffect(() => {
		if (appSettingsOpen) {
			playback.pause();
			void fullscreen.exit();
		}
	}, [appSettingsOpen, fullscreen, playback]);
	const selection = useMemo(() => new Selection(), []);
	const editor = useMemo(() => new DocumentEditor(projectId), [projectId]);
	/** What the daemon would refuse of the controls on screen, for a CapCut draft project (#1534). */
	const verdicts = useMemo(() => new DraftVerdicts(projectId), [projectId]);
	const exporter = useMemo(() => new ExportVideo(projectId), [projectId]);
	/** 복사 and 특성 복사 of this window (#1168). */
	const clipboard = useMemo(() => new Clipboard(), []);
	/** The timeline menu's small windows: 조각 다듬기 and 화면 자르기 (#1168). */
	const [segmentDialog, setSegmentDialog] = useState<{
		kind: "trim" | "crop";
		id: string;
	} | null>(null);
	/** 조각 교체: the file picker and the segment it replaces in. */
	const replaceInput = useRef<HTMLInputElement>(null);
	const replaceTarget = useRef<string | null>(null);
	const view = useStore(mirror.store);
	/**
	 * Another value when the 올릴 채널 on the screen may be another one: somebody picked it, the events were cut (#2290), or
	 * the script is in another language now, for which another channel is shown first (#2944).
	 */
	const channelRevision = [
		view.channelPicks + view.connections,
		view.doc && scriptLanguageOf(view.doc),
	].join();
	// a paired phone has AI when the Mac allowed it; every other page has it, the remote address too (#2135): there the
	// dock itself asks the daemon whether this device may use it (#2155) and shows a notice until it may
	const aiAllowed = pairedWorkspace
		? view.phoneAi === true && !view.error
		: true;
	const remoteAddress = onRemoteAddress(location);
	const aiDock = useAiDock(
		aiRequested && aiAllowed ? projectId : undefined,
		aiAllowed,
		projectId,
	);
	const name = view.summary?.name;
	useEffect(() => {
		if (name) onProjectName?.(projectId, name);
	}, [projectId, name, onProjectName]);
	const unsupportedFrameRate =
		view.doc !== null && !isFrameRateRenderable(view.doc.canvas.fps);
	const edit = useStore(editor.store);
	const exported = useStore(exporter.store);
	const docRef = useRef(view.doc);
	const [leftOpen, setLeftOpen] = useState(true);
	const [rightOpen, setRightOpen] = useState(true);
	/** The preview asked for the 격자 and 안내선 fields; a new object is a new ask. */
	const [guideAsk, setGuideAsk] = useState<GuideAsk | null>(null);
	const [timelineOpen, setTimelineOpen] = useState(true);
	// the sizes a person dragged the panes to (null: the CSS default, for the timeline taller for a frame's 11 tracks).
	// A folded panel keeps its width, so unfolding it gives that width back. The ranges are `../lib/panes.ts`.
	const [leftWidth, setLeftWidth] = usePaneSize(PANES.left.storageKey);
	const [rightWidth, setRightWidth] = usePaneSize(PANES.right.storageKey);
	const [previewWidth, setPreviewWidth] = usePaneSize(TALL_PREVIEW.storageKey);
	/** The same edge dragged during 같이 보기: for that many references, which another number lays out anew, and until the
	 *  last of them is taken away. Never kept, so closing it gives the kept width back. */
	const [besideDrag, setBesideDrag] = useState<{
		count: number;
		width: number | null;
	}>(NO_DRAG);
	const [timelineHeight, setTimelineHeight] = usePaneSize(
		PANES.timeline.storageKey,
	);
	const [aiWidth, setAiWidth] = usePaneSize(EDITOR_AI_PANE.storageKey);
	/** The grid of panels, in state so that its height is read once it is in the page. */
	const [panelGrid, setPanelGrid] = useState<HTMLDivElement | null>(null);
	const [gridHeight, setGridHeight] = useState(0);
	useLayoutEffect(() => {
		if (!panelGrid) return;
		const read = () => setGridHeight(panelGrid.clientHeight);
		read();
		const observer = new ResizeObserver(read);
		observer.observe(panelGrid);
		return () => observer.disconnect();
	}, [panelGrid]);
	const leftPane = useRef<HTMLElement>(null);
	const previewPane = useRef<HTMLDivElement>(null);
	const rightPane = useRef<HTMLElement>(null);
	const timelinePane = useRef<HTMLDivElement>(null);
	const aiPane = useRef<HTMLDivElement>(null);
	const overTimeline = (target: EventTarget | null) =>
		!!timelinePane.current?.contains(target as Node | null);
	/** The toolbar's 배치 menu (#2471): where it hangs, while it is open. */
	const arrangeButton = useRef<HTMLButtonElement>(null);
	const [arrangeMenu, setArrangeMenu] = useState<{
		x: number;
		y: number;
	} | null>(null);
	const { pick, arrangement, choose } = useArrangement(view.doc?.canvas);
	/** Where the preview drew each segment last (a ref: it changes while playing, the inspector reads it on a click). */
	const boxes = useRef<readonly SegmentBox[]>([]);
	// the second a page asked this editor to open at (`?at=`, #2865), taken once
	const [asking] = useState<{ at: number | undefined }>(() => ({
		at: editorSecondsOf(location.hash),
	}));
	const [panel, setPanel] = useState<Tool | null>(null);
	/** The project settings window (#1141): from 수정하기 in the details or the canvas size in the toolbar. */
	const [settingsOpen, setSettingsOpen] = useState(false);
	/** The category picked in each tool with a category list; a tool not in here shows its first. */
	const [categories, setCategories] = useState<{ [tool in Tool]?: string }>({});
	// the export dialog (#1145): open with the picture at the playhead (the default cover, #1164); its 내보내기 starts
	// the job. Picking another cover frame shows it in the preview by 훑기 (the playhead stays) and takes that picture.
	const [exportDialog, setExportDialog] = useState<{
		cover: string | null;
		at: number;
		/** 고른 조각 내보내기 (#1168): that segment alone. */
		segment?: string;
	} | null>(null);
	const exportDialogRef = useRef(false);
	exportDialogRef.current = exportDialog !== null;
	docRef.current = view.doc;
	/** Seeks to the second asked for once there is a document; then the address loses it, so a reload stays put. */
	const seekAsked = useCallback(() => {
		const at = asking.at;
		if (at === undefined || !docRef.current) return;
		asking.at = undefined;
		playback.seek(Math.round(at * 1_000_000));
		const rest = hashWithoutAt(location.hash);
		if (rest !== location.hash) history.replaceState(history.state, "", rest);
	}, [asking, playback]);

	useEffect(() => {
		mirror.start();
		if (pairedWorkspace) void mirror.refresh();
		const reopen = () => mirror.reopenIfClosed();
		window.addEventListener("focus", reopen);
		const off = onEditorReopened((at) => {
			reopen();
			if (at === undefined) return;
			asking.at = at;
			seekAsked();
		});
		return () => {
			off();
			window.removeEventListener("focus", reopen);
			mirror.stop();
		};
	}, [mirror, pairedWorkspace, asking, seekAsked]);
	useEffect(() => {
		verdicts.start();
		// every edit the controls send is held back when the daemon already refused it (#1534)
		editor.setDraftRefusal((c) => verdicts.refusal(c));
		return () => {
			editor.setDraftRefusal(undefined);
			verdicts.stop();
		};
	}, [verdicts, editor]);
	useEffect(
		() =>
			verdicts.follow(
				view.summary?.draft_project === true,
				view.summary?.revision ?? null,
			),
		[verdicts, view.summary?.draft_project, view.summary?.revision],
	);
	// a write of the draft without a new revision, or a reconnected stream: every answer may be old (#1534)
	// biome-ignore lint/correctness/useExhaustiveDependencies: the counters are the signal, not values read here
	useEffect(
		() => verdicts.invalidate(),
		[verdicts, view.draftWrites, view.connections],
	);
	// back from CapCut (a font downloaded, the draft saved there): no event says so, so the window's return does
	useEffect(() => watchWindowReturns(verdicts), [verdicts]);
	useEffect(() => () => playback.dispose(), [playback]);
	useEffect(() => () => exporter.stop(), [exporter]);
	// an edit after a failed export clears its band (a new export clears it too)
	const revision = view.summary?.revision;
	const seenRevision = useRef(revision);
	useEffect(() => {
		if (revision === undefined) return;
		if (seenRevision.current !== undefined && seenRevision.current !== revision)
			exporter.documentChanged();
		seenRevision.current = revision;
	}, [revision, exporter]);
	useEffect(() => {
		if (!view.doc) return;
		playback.setDuration(documentDuration(view.doc));
		// after the length: a seek is held to it
		seekAsked();
	}, [view.doc, playback, seekAsked]);
	// a reference that left the document (deleted, an undo) leaves the preview too
	useEffect(() => {
		if (!view.doc) return;
		for (const id of placed) if (!findAsset(view.doc, id)) together.close(id);
	}, [view.doc, placed, together]);
	useEffect(() => {
		if (placed.length === 0) setBesideDrag(NO_DRAG);
	}, [placed]);
	// After an undo, the segments it brought back: the first in time is selected (CapCut식). An undone delete of a main
	// segment brings its 딸린 조각 back too (a sound may start before it); the main segment is the one selected.
	const restoreRef = useRef<VideoDocument | null>(null);
	useEffect(() => {
		const before = restoreRef.current;
		if (!before || !view.doc || view.doc === before) return;
		restoreRef.current = null;
		const had = new Set(
			before.tracks.flatMap((t) => t.segments.map((x) => x.id)),
		);
		const back = view.doc.tracks
			.flatMap((t) =>
				t.segments.map((x) => ({ x, main: t.main !== undefined ? 0 : 1 })),
			)
			.filter(({ x }) => !had.has(x.id))
			.sort((a, b) => a.main - b.main || a.x.at_us - b.x.at_us)[0]?.x;
		if (back) selection.select(back.id);
	}, [view.doc, selection]);
	// A selected segment that an edit removed is no longer selected.
	useEffect(() => {
		const id = selection.current;
		if (
			id &&
			view.doc &&
			!view.doc.tracks.some((t) => t.segments.some((s) => s.id === id))
		)
			selection.select(null);
	}, [view.doc, selection]);

	const s = view.summary;
	const canUndo = !!s?.can_undo && !edit.dragging;
	const canRedo = !!s?.can_redo && !edit.dragging;
	const dragRef = useRef(edit.dragging);
	dragRef.current = edit.dragging;
	const [dropping, setDropping] = useState(false);

	const { actions, menuDeps } = useEditorActions({
		projectId,
		editor,
		playback,
		selection,
		clipboard,
		docRef,
		dragRef,
		restoreRef,
		replaceInput,
		replaceTarget,
		setSegmentDialog,
		setExportDialog,
	});

	useEffect(() => {
		if (!view.doc || unsupportedFrameRate || appSettingsOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (
				pairedWorkspace &&
				!isFullscreenShortcut(e) &&
				!keepsWorkingInFullscreen(e)
			)
				return;
			// the export dialog is modal: the editor's keys wait until it closes
			if (
				e.target instanceof Element &&
				e.target.closest("#ai-dock") &&
				!regionStepOf(e)
			)
				return;
			if (e.defaultPrevented || keyBelongsToField(e) || exportDialogRef.current)
				return;
			// 전체 화면 미리보기 (#1639): the key goes in and out, and in it only play and step still work
			if (isFullscreenShortcut(e)) {
				e.preventDefault();
				void fullscreen.toggle();
				return;
			}
			if (fullscreen.active.get() && !keepsWorkingInFullscreen(e)) return;
			// F6 and Shift+F6 walk the regions (#1739); the browser keeps F6 for its address bar unless it is refused
			const regionStep = regionStepOf(e);
			if (regionStep) {
				e.preventDefault();
				if (!e.repeat) moveRegionFocus(regionStep);
				return;
			}
			// the CapCut-style edit keys (#1720); a held key acts once
			const editKey = editKeyOf(e);
			if (editKey) {
				e.preventDefault();
				if (e.repeat) return;
				switch (editKey) {
					case "split-all":
						actions.splitAll();
						break;
					case "split-mode":
						setTimelineMode("split");
						break;
					case "select-mode":
						setTimelineMode("select");
						break;
					case "magnet":
						actions.magnet();
						break;
					case "snap":
						toggleSnap();
						break;
				}
				return;
			}
			const mod = e.metaKey || e.ctrlKey;
			const fps = docRef.current?.canvas.fps;
			// the timeline menu's keys (#1168): the same function as its items, on the selected segment
			const chosen = selection.current;
			const onChosen = (id: string) => {
				e.preventDefault();
				const doc = docRef.current;
				const found =
					chosen && doc
						? doc.tracks.find((t) => t.segments.some((x) => x.id === chosen))
						: undefined;
				if (!chosen || !found) return;
				void runMenuAction(
					id,
					{
						kind: "segment",
						segmentId: chosen,
						trackId: found.id,
						at_us: playback.state.time_us,
					},
					menuDeps,
				);
			};
			// Cmd on a Mac, Ctrl elsewhere, as the menu shows them (menuKeyOf)
			const menuKey = menuKeyOf(e);
			if (menuKey === "paste") {
				// the platform's paste chord is left to the browser: its paste event carries the system clipboard
				// (onPaste below). The other chord (Ctrl+V on a Mac) has no paste event, so it pastes the copied 조각 here.
				if (isNativePasteChord(e, isMac())) return;
				e.preventDefault();
				void pasteAtPlayhead(menuDeps);
				return;
			}
			// 특성 붙여넣기 (⇧⌘V) with no 조각 chosen does nothing; left alone, the browser would answer it with a paste event
			if (menuKey === "paste-attributes" && !chosen) {
				e.preventDefault();
				return;
			}
			if (menuKey && chosen) return onChosen(menuKey);
			if (e.code === "Space") {
				e.preventDefault();
				playback.toggle();
			} else if (mod && e.key.toLowerCase() === "z") {
				e.preventDefault();
				if (e.shiftKey) actions.redo();
				else actions.undo();
			} else if (mod && e.key.toLowerCase() === "y") {
				e.preventDefault();
				actions.redo();
			} else if (
				(mod && !e.shiftKey && e.key.toLowerCase() === "b") ||
				(!mod && !e.altKey && e.code === "KeyS")
			) {
				e.preventDefault();
				actions.split();
			} else if (!mod && (e.key === "Delete" || e.key === "Backspace")) {
				e.preventDefault();
				actions.remove();
			} else if (
				!mod &&
				!e.altKey &&
				(e.code === "KeyQ" || e.code === "KeyW")
			) {
				e.preventDefault();
				actions.removeSide(e.code === "KeyQ" ? "left" : "right");
			} else if (e.key === "Escape" && selection.current) {
				e.preventDefault();
				selection.select(null);
			} else if (
				!mod &&
				fps &&
				(e.key === "ArrowLeft" || e.key === "ArrowRight")
			) {
				e.preventDefault();
				const by = e.key === "ArrowLeft" ? -1 : 1;
				const now = playback.state.time_us;
				if (e.shiftKey) playback.seek(now + by * 1_000_000);
				else
					playback.seek(
						frameStartUs(Math.max(0, frameAtUs(now, fps) + by), fps),
					);
			}
		};
		// Cmd+V outside a field (#2399): files on the system clipboard go in as a drop does, else the copied 조각. The
		// same pairs of conditions as the keys above: a phone window, the AI dock, a field, the export dialog, 전체 화면.
		const onPaste = (e: ClipboardEvent) => {
			if (
				pairedWorkspace ||
				e.defaultPrevented ||
				exportDialogRef.current ||
				fullscreen.active.get() ||
				(e.target instanceof Element && e.target.closest("#ai-dock")) ||
				keyBelongsToField({ key: "v", target: e.target })
			)
				return;
			const data = e.clipboardData;
			const action = decidePaste({
				files: Array.from(data?.files ?? []),
				text: data?.getData("text/plain") ?? "",
				types: Array.from(data?.types ?? []),
				segmentCopy: clipboard.state.segment !== null,
			});
			if (action.kind === "ignore") return;
			e.preventDefault();
			if (action.kind === "import-files")
				void actions.importFiles(action.files);
			else void pasteAtPlayhead(menuDeps);
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("paste", onPaste);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("paste", onPaste);
		};
	}, [
		playback,
		fullscreen,
		actions,
		selection,
		menuDeps,
		clipboard,
		view.doc,
		pairedWorkspace,
		appSettingsOpen,
		unsupportedFrameRate,
	]);

	// A file dragged from the desktop must never make the page navigate to it (a browser tab would leave the
	// editor); over the editor it goes in at the playhead (the timeline takes its own drops, at the pointer time).
	useEffect(() => {
		const hasFiles = (e: DragEvent) =>
			Array.from(e.dataTransfer?.types ?? []).includes("Files");
		const over = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
		};
		const drop = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			setDropping(false);
		};
		window.addEventListener("dragover", over);
		window.addEventListener("drop", drop);
		return () => {
			window.removeEventListener("dragover", over);
			window.removeEventListener("drop", drop);
		};
	}, []);

	// a paired phone has no tools and no 속성 panel: the preview and the timeline, in 가로
	const shownArrangement = pairedWorkspace ? "wide" : arrangement;
	const leftShown = leftOpen && !pairedWorkspace;
	const rightShown = rightOpen && !pairedWorkspace;
	/** The room the grid's columns share: the grid less the gaps between its islands (#1728). */
	const columnRoom = () => {
		if (!panelGrid) return window.innerWidth;
		const style = getComputedStyle(panelGrid);
		const columns = style.gridTemplateColumns.split(" ").length;
		const gap = Number.parseFloat(style.columnGap) || 0;
		return panelGrid.clientWidth - gap * Math.max(0, columns - 1);
	};
	const widthOf = (el: HTMLElement | null) =>
		el?.getBoundingClientRect().width ?? 0;
	// 가로 keeps the preview's minimum between the two side panels; 세로 keeps 속성's beside its own preview
	const leftRange = () =>
		shownArrangement === "tall"
			? sideLimits("left", columnRoom(), widthOf(previewPane.current), {
					keep: PANES.right.min,
				})
			: sideLimits("left", columnRoom(), widthOf(rightPane.current));
	const rightRange = () =>
		sideLimits("right", columnRoom(), widthOf(leftPane.current));
	const previewRange = () =>
		tallPreviewLimits(
			columnRoom(),
			(leftShown ? PANES.left.min : 0) + (rightShown ? PANES.right.min : 0),
		);

	const lastUndo = s?.undo?.at(-1);
	const lastRedo = s?.redo?.at(-1);
	const doc = pairedWorkspace && view.error ? null : view.doc;
	const projectSettings = !pairedWorkspace && doc && (
		<ProjectSettings
			doc={doc}
			editor={editor}
			path={s?.display_path ?? s?.path}
			fullPath={s?.path}
			open={settingsOpen}
			onClose={() => setSettingsOpen(false)}
		/>
	);
	if (doc && unsupportedFrameRate) {
		const { num, den } = doc.canvas.fps;
		return (
			<main className="center" data-testid="unsupported-frame-rate">
				<h1>{doc.name}</h1>
				<p role="alert">
					이 프로젝트의 프레임 속도({num}/{den} fps)로는 미리보기와 내보내기를
					할 수 없습니다.{" "}
					{pairedWorkspace
						? "Mac에서 프레임 속도를 변경하세요."
						: "프로젝트 설정에서 프레임 속도를 선택하고 저장하세요."}
				</p>
				{(edit.error || view.error) && (
					<p role="alert">{edit.error ?? view.error}</p>
				)}
				{!pairedWorkspace && (
					<Button variant="primary" onClick={() => setSettingsOpen(true)}>
						프로젝트 설정
					</Button>
				)}{" "}
				<Button onClick={onHome}>
					{pairedWorkspace ? "모든 영상으로" : "홈으로"}
				</Button>
				{projectSettings}
			</main>
		);
	}
	const aiProps = {
		editorProject: doc ?? undefined,
		analysis: view.summary?.analysis !== undefined,
		workspacePhone: pairedWorkspace,
		remote: remoteAddress,
		dock: aiDock,
		inputs: aiInputs,
		setInputs: setAiInputs,
		activity: aiActivity,
		...(onAnalysis ? { onAnalysis } : {}),
	};
	const framed = !!(doc && frameOf(doc));
	// the 검토 tab counts the timeline's open notes; notes on a reference's own time live in the 레퍼런스 panel
	const openNotes = doc
		? timelineNotes(doc).filter((n) => n.status === "open").length
		: 0;
	const references = doc ? referenceAssets(doc).length : 0;
	const beside = doc
		? placed.flatMap(
				(id) => referenceAssets(doc).find((m) => m.id === id) ?? [],
			)
		: [];
	const canvasRatio = doc ? doc.canvas.width / doc.canvas.height : 1;
	// 세로 with a column beside the preview has its full height for them: the video large, two or more references stacked
	const besideRoom = besideLayout(
		gridHeight,
		canvasRatio,
		beside.map(referenceRatio),
		beside.length > 1 &&
			shownArrangement === "tall" &&
			(leftShown || rightShown),
	);
	/** 세로's preview column: as dragged, or just wide enough for the picture, or for all of 같이 보기. */
	const tallWidth =
		beside.length === 0
			? (previewWidth ?? tallPreviewWidth(gridHeight, canvasRatio))
			: ((besideDrag.count === beside.length ? besideDrag.width : null) ??
				besideRoom.width);
	// a frame project opens on 만들기, any other on 미디어; the person's pick wins after that
	const shown: Tool = panel ?? (framed ? "make" : "media");
	const categoryOf = (tool: Tool): string | undefined =>
		categories[tool] ?? OPENS_ON[tool] ?? CATEGORIES[tool]?.[0]?.id;
	const pickCategory = (tool: Tool, category: string) =>
		setCategories((c) => ({ ...c, [tool]: category }));
	/** "+ 가져오기 > 라이브러리에서" (CapCut식, #1141): the shared library lives in the 오디오 tool (#1144). */
	const openLibrary = () => {
		pickCategory("audio", "music");
		setPanel("audio");
	};
	const tabs: Omit<ToolTab<Tool>, "label">[] = [
		{ id: "media", icon: <LayersIcon />, testId: "rail-media" },
		{ id: "audio", icon: <AudioIcon />, testId: "rail-audio" },
		{ id: "text", icon: <TextIcon />, testId: "rail-text" },
		{ id: "subtitle", icon: <CaptionIcon />, testId: "rail-subtitle" },
		{ id: "shape", icon: <ShapeIcon />, testId: "rail-shape" },
		...(framed
			? [{ id: "make" as Tool, icon: <SparklesIcon />, testId: "rail-make" }]
			: []),
		{
			id: "reference",
			icon: <MediaIcon />,
			testId: "rail-reference",
			ariaLabel: references > 0 ? `레퍼런스 ${references}개` : undefined,
		},
		{ id: "cuts", icon: <ScissorsIcon />, testId: "rail-cuts" },
		{ id: "publish", icon: <UploadIcon />, testId: "rail-publish" },
		{
			id: "review",
			icon: <ClipboardIcon />,
			testId: "rail-review",
			ariaLabel: openNotes > 0 ? `검토, 열린 노트 ${openNotes}개` : undefined,
			badge: openNotes,
		},
	];
	const tools: ToolTab<Tool>[] = tabs.map((t) => ({
		...t,
		label: TOOL_NAMES[t.id],
	}));
	// the last edit and who made it: people and agents share one record, so it stays on the toolbar (#1731)
	const lastEditWho =
		lastUndo && ACTOR[lastUndo.actor] ? ` (${ACTOR[lastUndo.actor]})` : "";
	const lastEditWhat = lastUndo ? lastUndo.label : "편집 기록 없음";
	const lastEdit = `${lastUndo ? "마지막 편집: " : ""}${lastEditWhat}${lastEditWho}`;
	const saveState = s
		? s.last_save_error
			? "저장 실패"
			: s.saved_revision === s.revision
				? "저장됨"
				: "저장 중"
		: "";
	return (
		<DraftChecksProvider verdicts={verdicts} editor={editor}>
			<div
				className={
					pairedWorkspace
						? `studio-app editor ${phoneStyles.workspace}`
						: "studio-app editor"
				}
				tabIndex={-1}
				data-testid="editor"
				data-project-id={projectId}
				data-revision={s?.revision ?? ""}
				data-pending={edit.pending}
				style={
					{
						"--editor-ai-width": aiWidth ? `${aiWidth}px` : undefined,
						"--editor-ai-min": `${EDITOR_AI_PANE.min}px`,
						"--editor-ai-max": `${EDITOR_AI_PANE.max}px`,
						"--editor-work-min": `${EDITOR_AI_PANE.workMin}px`,
					} as CSSProperties
				}
			>
				{/* everything but the AI 작업실, which stands beside it (#2498) */}
				<div className="editor-work">
					{/* the first of the F6 regions (#1739): it takes the focus by code only, so the Tab order is unchanged */}
					{/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: a banner landmark takes a name (ARIA 1.2); the rule does not know the page-level header's role */}
					<header className="editor-topbar" tabIndex={-1} aria-label="툴바">
						{pairedWorkspace ? (
							<>
								<Button onClick={onBack} data-testid="back-to-projects">
									모든 영상으로
								</Button>
								<div className="editor-identity">
									<h1>{doc?.name ?? "프로젝트"}</h1>
								</div>
								{aiAllowed && doc && <AiDockToggle dock={aiDock} showLabel />}
							</>
						) : (
							<>
								{/* No other editor opens from here (#2166): the dashboard window or tab is the way to another video. Only
							    where this editor has no dashboard of its own to go back to (a plain tab, the remote address, a small
							    screen) a quiet back button stays. */}
								{hasDashboard ? null : (
									<Button
										variant="ghost"
										className="editor-back"
										icon={<BackIcon size={14} />}
										data-testid="back-to-projects"
										onClick={onBack}
									>
										모든 영상
									</Button>
								)}
								{/* the project name is the line that leads; the folder is a quieter second line (its whole path is the title) (#2092) */}
								<div className="editor-identity">
									<h1 title={doc?.name}>
										{doc?.name ??
											(view.error ? (
												"불러오지 못함"
											) : (
												<>
													<LoaderIcon spinning inline size={12} /> 불러오는 중
												</>
											))}
									</h1>
									{s ? (
										<PathText
											className="editor-path"
											path={s.display_path ?? s.path}
											full={s.path}
											testId="editor-path"
										/>
									) : null}
								</div>
								<span
									className="editor-last-edit"
									data-testid="last-edit"
									title={lastEdit}
								>
									{lastUndo ? (
										<span className="editor-last-edit-label">
											마지막 편집:{" "}
										</span>
									) : null}
									<span className="editor-last-edit-what">{lastEditWhat}</span>
									{lastEditWho ? <span>{lastEditWho}</span> : null}
								</span>
								<div className="editor-top-actions">
									{s ? (
										<span
											className={`draft-state${s.last_save_error ? " is-failed" : ""}${view.live ? "" : " is-offline"}`}
											role="status"
											data-testid="save-state"
											title={
												view.live
													? (s.last_save_error ?? saveState)
													: "데몬 연결이 끊겼습니다. 다시 잇는 중입니다"
											}
										>
											{s.last_save_error ? <WarningIcon /> : <CheckIcon />}
											<span>{saveState}</span>
										</span>
									) : null}
									<button
										type="button"
										className="chrome-button"
										data-testid="undo"
										aria-label="되돌리기"
										title={
											lastUndo
												? `되돌리기: ${lastUndo.label} (⌘Z)`
												: "되돌리기 (⌘Z)"
										}
										disabled={!canUndo}
										onClick={actions.undo}
									>
										<UndoIcon />
									</button>
									<button
										type="button"
										className="chrome-button"
										data-testid="redo"
										aria-label="다시 실행"
										title={
											lastRedo
												? `다시 실행: ${lastRedo.label} (⇧⌘Z)`
												: "다시 실행 (⇧⌘Z)"
										}
										disabled={!canRedo}
										onClick={actions.redo}
									>
										<RedoIcon />
									</button>
									<fieldset
										className="workspace-view-tools"
										aria-label="편집기 배치"
									>
										<button
											type="button"
											className="chrome-button"
											aria-expanded={leftOpen}
											aria-controls={doc ? PANEL_IDS.left : undefined}
											aria-label="왼쪽 패널"
											title="왼쪽 패널"
											onClick={() => setLeftOpen(!leftOpen)}
										>
											{leftOpen ? <PanelLeftIcon /> : <PanelLeftDashedIcon />}
										</button>
										<button
											type="button"
											className="chrome-button"
											aria-expanded={rightOpen}
											aria-controls={doc ? PANEL_IDS.right : undefined}
											aria-label="속성 패널"
											title="속성 패널"
											onClick={() => setRightOpen(!rightOpen)}
										>
											{rightOpen ? (
												<PanelRightIcon />
											) : (
												<PanelRightDashedIcon />
											)}
										</button>
										<button
											type="button"
											className="chrome-button"
											aria-expanded={timelineOpen}
											aria-controls={doc ? PANEL_IDS.timeline : undefined}
											aria-label="타임라인"
											title="타임라인"
											onClick={() => setTimelineOpen(!timelineOpen)}
										>
											{timelineOpen ? (
												<PanelBottomIcon />
											) : (
												<PanelBottomDashedIcon />
											)}
										</button>
										{doc ? (
											<button
												ref={arrangeButton}
												type="button"
												className="chrome-button arrangement-button"
												data-testid="arrangement"
												data-arrangement={arrangement}
												aria-haspopup="menu"
												aria-expanded={arrangeMenu !== null}
												aria-label={`배치: ${ARRANGEMENT_NAMES[arrangement]}${pick ? "" : " (영상 비율에 맞춤)"}`}
												title={`배치: ${ARRANGEMENT_NAMES[arrangement]}${pick ? "" : " (영상 비율에 맞춤)"}`}
												onClick={(e) => {
													if (arrangeMenu) {
														setArrangeMenu(null);
														return;
													}
													const box = e.currentTarget.getBoundingClientRect();
													setArrangeMenu({ x: box.left, y: box.bottom + 4 });
												}}
											>
												<ArrangementIcon />
												<span className="arrangement-label">
													배치: {ARRANGEMENT_NAMES[arrangement]}
												</span>
											</button>
										) : null}
									</fieldset>
									{arrangeMenu ? (
										<ContextMenu
											x={arrangeMenu.x}
											y={arrangeMenu.y}
											opener={arrangeButton}
											label="배치"
											testId="arrangement-menu"
											entries={(
												[
													[null, "arrangement-follow", "영상 비율에 맞춤"],
													["wide", "arrangement-wide", ARRANGEMENT_NAMES.wide],
													["tall", "arrangement-tall", ARRANGEMENT_NAMES.tall],
												] as const
											).map(([value, id, label]) => ({
												kind: "item",
												id,
												label,
												radio: true,
												checked: pick === value,
											}))}
											onPick={(id) =>
												choose(
													id === "arrangement-follow"
														? null
														: (id.slice("arrangement-".length) as Arrangement),
												)
											}
											onClose={() => setArrangeMenu(null)}
										/>
									) : null}
									{aiAllowed && doc && <AiDockToggle dock={aiDock} showLabel />}
									<Button
										variant="primary"
										data-testid="export"
										disabled={
											exported.status === "running" ||
											!doc ||
											documentDuration(doc) <= 0
										}
										title={
											doc && documentDuration(doc) <= 0
												? "내보낼 것이 없습니다. 먼저 에셋이나 글자를 넣으세요"
												: undefined
										}
										onClick={() => {
											playback.pause();
											setExportDialog({
												cover: previewPicture(),
												at: playback.state.time_us,
											});
										}}
									>
										<ExportIcon />
										{exported.status === "running"
											? `내보내는 중 ${Math.round(exported.progress * 100)}%`
											: "내보내기"}
									</Button>
									<AppSettings />
								</div>
							</>
						)}
					</header>
					<ExportBand state={exported} onStop={() => void exporter.cancel()} />
					{exportDialog && doc && s ? (
						<ExportDialog
							doc={doc}
							outputDir={s.output_path}
							cover={exportDialog.cover}
							playheadUs={exportDialog.at}
							coverAt={async (us, exportDoc) => {
								if (exportDialog.segment) {
									return exportCover(
										exportDoc,
										us,
										view.table,
										view.fonts,
										(id) => daemon.mediaUrl(projectId, id),
										(path) =>
											path.startsWith("luts/")
												? daemon.projectLutUrl(projectId, path)
												: daemon.lutUrl(path),
									);
								}
								const d = docRef.current;
								const canvas = document.querySelector<HTMLCanvasElement>(
									'[data-testid="preview-canvas"]',
								);
								if (!d || !canvas) return null;
								const last = Math.max(
									0,
									frameCount(documentDuration(d), d.canvas.fps) - 1,
								);
								const want = String(
									Math.min(last, frameAtUs(us, d.canvas.fps)),
								);
								playback.scrub(us);
								const t0 = performance.now();
								while (
									canvas.dataset.frame !== want &&
									performance.now() - t0 < 3000
								)
									await new Promise((r) =>
										requestAnimationFrame(() => r(null)),
									);
								return previewPicture();
							}}
							imageUrl={(id) => daemon.mediaUrl(projectId, id)}
							onCancel={() => {
								playback.scrub(null);
								setExportDialog(null);
							}}
							{...(exportDialog.segment
								? {
										only: segmentName(doc, exportDialog.segment),
										segmentId: exportDialog.segment,
									}
								: {})}
							onExport={(params) => {
								playback.scrub(null);
								const segment = exportDialog.segment;
								setExportDialog(null);
								void exporter.start(selectedExportParams(params, segment));
							}}
						/>
					) : null}
					{segmentDialog && doc
						? (() => {
								const found = doc.tracks
									.flatMap((t) => t.segments)
									.find((x) => x.id === segmentDialog.id);
								if (!found) return null;
								const close = () => setSegmentDialog(null);
								return segmentDialog.kind === "trim" ? (
									<TrimDialog
										doc={doc}
										segment={found}
										editor={editor}
										onClose={close}
									/>
								) : (
									<CropDialog segment={found} editor={editor} onClose={close} />
								);
							})()
						: null}
					<input
						ref={replaceInput}
						type="file"
						hidden
						accept={DESKTOP_MEDIA_ACCEPT}
						data-testid="replace-file"
						onChange={(e) => {
							const file = e.currentTarget.files?.[0];
							const id = replaceTarget.current;
							e.currentTarget.value = "";
							replaceTarget.current = null;
							if (!file || !id) return;
							void editor.importMedia(file).then((media) => {
								const segment = docRef.current?.tracks
									.flatMap((t) => t.segments)
									.find((x) => x.id === id);
								if (!media || !segment) return;
								return editor.apply(
									replaceCommands(segment, media.asset),
									"조각 교체",
								);
							});
						}}
					/>
					{view.error || edit.error || view.draftWarnings.length > 0 ? (
						<div className="warn-band" role="alert" data-testid="edit-error">
							<WarningIcon />
							{edit.error ?? view.error ?? view.draftWarnings.join(" ")}
							{(pairedWorkspace || !view.doc) && view.error && (
								<Button
									onClick={() => {
										mirror.recheck();
										void mirror.refresh();
									}}
								>
									다시 연결
								</Button>
							)}
							{!pairedWorkspace && edit.draftChanged ? (
								<Button
									data-testid="draft-reimport"
									onClick={() => void editor.reimportDraft()}
								>
									초안 다시 불러오기
								</Button>
							) : null}
							{edit.draftSegments.length > 0 ? (
								<DraftSegmentsButton
									segments={edit.draftSegments}
									doc={view.doc ?? null}
									selection={selection}
								/>
							) : null}
							{/* a refused edit's message can be closed (#1700); a changed draft keeps its band and its 초안 다시 불러오기 */}
							{edit.error && !edit.draftChanged ? (
								<button
									type="button"
									className="warn-band-close"
									aria-label="닫기"
									title="닫기"
									data-testid="edit-error-close"
									onClick={() => editor.clearError()}
								>
									<CloseIcon size={14} />
								</button>
							) : null}
						</div>
					) : null}
					<DraftLeftoverBand
						leftover={view.draftLeftover}
						onRecheck={() => mirror.recheck()}
					/>
					{!view.live && s && !pairedWorkspace ? (
						<div className="studio-notice" role="status">
							데몬 연결이 끊겼습니다. 자동으로 다시 연결합니다.
						</div>
					) : null}
					{doc ? (
						<main className="editor-main" aria-label="편집기 작업 공간">
							{/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target for files dragged from the desktop; the same files go in through the labelled 이미지 / 영상 / 소리 button */}
							<div
								className={`editor-panels${leftShown ? "" : " left-collapsed"}${rightShown ? "" : " right-collapsed"}${dropping ? " is-drop-target" : ""}`}
								data-arrangement={shownArrangement}
								ref={setPanelGrid}
								style={
									{
										...paneVars(),
										"--left-width": leftWidth ? `${leftWidth}px` : undefined,
										"--right-width": rightWidth ? `${rightWidth}px` : undefined,
										"--preview-width": `${tallWidth}px`,
									} as CSSProperties
								}
								data-testid="editor-drop"
								// the timeline takes its own drops, at the time under the pointer
								onDragOver={(e) => {
									if (
										pairedWorkspace ||
										overTimeline(e.target) ||
										!e.dataTransfer.types.includes("Files")
									)
										return;
									e.preventDefault();
									if (!dropping) setDropping(true);
								}}
								onDragLeave={(e) => {
									if (
										!e.currentTarget.contains(e.relatedTarget as Node | null) ||
										overTimeline(e.relatedTarget)
									)
										setDropping(false);
								}}
								onDrop={(e) => {
									if (
										pairedWorkspace ||
										overTimeline(e.target) ||
										!e.dataTransfer.files.length
									)
										return;
									e.preventDefault();
									setDropping(false);
									void actions.importFiles(Array.from(e.dataTransfer.files));
								}}
							>
								{!pairedWorkspace && (
									<ActionPanel
										id={PANEL_IDS.left}
										className="workspace-left"
										hidden={!leftOpen}
										ariaLabel="왼쪽 패널"
										tabIndex={-1}
										ref={leftPane}
									>
										<ToolTabs<Tool>
											tools={tools}
											selected={shown}
											onSelect={(id) => setPanel(id)}
										/>
										<ToolPanel tool="make" shown={shown}>
											<ShortSteps
												projectId={projectId}
												doc={doc}
												editor={editor}
												channelRevision={channelRevision}
												onSound={() => playback.pause()}
											/>
										</ToolPanel>
										<ToolPanel
											tool="media"
											shown={shown}
											category={categoryOf("media")}
											onCategory={pickCategory}
										>
											<div
												className="tool-category-view"
												hidden={categoryOf("media") !== "import"}
											>
												<MediaBin
													projectId={projectId}
													doc={doc}
													editor={editor}
													playback={playback}
													selection={selection}
													onImport={actions.importToBin}
													onLibrary={openLibrary}
												/>
											</div>
											<div
												className="tool-category-view"
												hidden={categoryOf("media") !== "search"}
											>
												<VisualSearch
													projectId={projectId}
													doc={doc}
													editor={editor}
													playback={playback}
													selection={selection}
													active={
														shown === "media" &&
														categoryOf("media") === "search"
													}
												/>
											</div>
											{["image", "video"].map((kind) => (
												<div
													key={kind}
													className="tool-category-view"
													hidden={categoryOf("media") !== `${kind}-generation`}
												>
													<GenerationPanel
														kind={kind as "image" | "video"}
														projectId={projectId}
														doc={doc}
														editor={editor}
														playback={playback}
														selection={selection}
													/>
												</div>
											))}
										</ToolPanel>
										<ToolPanel
											tool="audio"
											shown={shown}
											category={categoryOf("audio")}
											onCategory={pickCategory}
										>
											<div
												className="tool-category-view"
												hidden={
													categoryOf("audio") !== "import" &&
													categoryOf("audio") !== "favorites"
												}
											>
												{shown !== "audio" ? null : categoryOf("audio") ===
													"import" ? (
													<MediaBin
														sound
														projectId={projectId}
														doc={doc}
														editor={editor}
														playback={playback}
														selection={selection}
														onImport={actions.importToBin}
														onLibrary={openLibrary}
													/>
												) : categoryOf("audio") === "favorites" ? (
													<LibrarySounds
														category="favorites"
														projectId={projectId}
														onInsert={(file) => actions.importFiles([file])}
													/>
												) : null}
											</div>
											{(["music", "sfx"] as const).map((category) => (
												<div
													key={category}
													className="tool-category-view"
													hidden={categoryOf("audio") !== category}
												>
													<AudioLibraryPanel
														active={
															shown === "audio" &&
															categoryOf("audio") === category
														}
														category={category}
														projectId={projectId}
														doc={doc}
														editor={editor}
														playback={playback}
														selection={selection}
														onInsert={(file) =>
															// a sound effect is bound to the words of the clip it marks (효과음 묶기, #1626)
															actions.importFiles([file], undefined, {
																bind: category === "sfx",
															})
														}
													/>
												</div>
											))}

											<div
												className="tool-category-view"
												hidden={categoryOf("audio") !== "audio-generation"}
											>
												<GenerationPanel
													kind="audio"
													projectId={projectId}
													doc={doc}
													editor={editor}
													playback={playback}
													selection={selection}
												/>
											</div>
										</ToolPanel>
										<ToolPanel
											tool="text"
											shown={shown}
											category={categoryOf("text")}
											onCategory={pickCategory}
										>
											<TextPanel
												subtitle={false}
												category={categoryOf("text")}
												projectId={projectId}
												doc={doc}
												editor={editor}
												onAdd={(subtitle, made) =>
													actions.text(subtitle, undefined, made)
												}
												selection={selection}
												playback={playback}
												projectDir={s?.path}
											/>
										</ToolPanel>
										<ToolPanel
											tool="subtitle"
											shown={shown}
											category={categoryOf("subtitle")}
											onCategory={pickCategory}
										>
											<TextPanel
												subtitle
												category={categoryOf("subtitle")}
												projectId={projectId}
												doc={doc}
												editor={editor}
												onAdd={(subtitle, made) =>
													actions.text(subtitle, undefined, made)
												}
												selection={selection}
												playback={playback}
												projectDir={s?.path}
											/>
										</ToolPanel>
										<ToolPanel
											tool="shape"
											shown={shown}
											category={categoryOf("shape")}
											onCategory={pickCategory}
										>
											<ShapePanel onAdd={() => actions.shape()} />
										</ToolPanel>
										<ToolPanel tool="reference" shown={shown}>
											<References
												projectId={projectId}
												doc={doc}
												editor={editor}
												playback={playback}
												together={together}
												onAnalyse={onAnalyse}
											/>
										</ToolPanel>
										<ToolPanel tool="cuts" shown={shown}>
											<CutSuggestionsPanel
												projectId={projectId}
												doc={doc}
												editor={editor}
											/>
										</ToolPanel>
										<ToolPanel tool="publish" shown={shown}>
											{shown === "publish" ? (
												<PublishPanel
													projectId={projectId}
													channelRevision={channelRevision}
													narration={narrationOf(doc)}
													exportId={
														exported.status === "done" ? exported.jobId : null
													}
												/>
											) : null}
										</ToolPanel>
										<ToolPanel tool="review" shown={shown}>
											<Review
												doc={doc}
												editor={editor}
												playback={playback}
												selection={selection}
											/>
										</ToolPanel>
									</ActionPanel>
								)}
								<div className="workspace-canvas" ref={previewPane}>
									<Preview
										pairedPhone={pairedWorkspace}
										projectId={projectId}
										documentRevision={
											view.summary?.revision === undefined
												? undefined
												: String(view.summary.revision)
										}
										doc={doc}
										table={view.table}
										fonts={view.fonts}
										playback={playback}
										selection={selection}
										editor={editor}
										fullscreen={fullscreen}
										onBoxes={(b) => {
											boxes.current = b;
										}}
										onOpenSettings={() => setSettingsOpen(true)}
										onOpenGuides={(id) => {
											// the fields are the 속성 panel's with nothing picked
											selection.select(null);
											setRightOpen(true);
											setGuideAsk({ ...(id ? { id } : {}) });
										}}
										beside={
											beside.length > 0
												? {
														references: (
															<BesideReferences
																projectId={projectId}
																doc={doc}
																references={beside}
																playback={playback}
																view={together}
															/>
														),
														head: <BesideVideoHead view={together} />,
														vars: besideRoom.vars,
													}
												: undefined
										}
									/>
									<Transport
										playback={playback}
										fps={doc.canvas.fps}
										fullscreen={fullscreen}
									/>
									<MobileEditBar
										alwaysVisible={pairedWorkspace}
										doc={doc}
										playback={playback}
										selection={selection}
										onSplit={actions.split}
										onTrim={actions.removeSide}
										onDelete={actions.remove}
									/>
								</div>
								{!pairedWorkspace && (
									<ActionPanel
										id={PANEL_IDS.right}
										className="workspace-right"
										hidden={!rightOpen}
										ariaLabel="속성"
										ref={rightPane}
									>
										<FocusScope
											autoFocus={false}
											contain={false}
											className="inspector-focus-scope"
										>
											<Inspector
												projectId={projectId}
												doc={doc}
												selection={selection}
												playback={playback}
												editor={editor}
												families={view.families}
												libraryFamilies={view.libraryFamilies}
												onAddShapeTextWatermark={(shape, made) =>
													actions.shapeTextWatermark(shape, made)
												}
												onAddShapeImageWatermark={(shape, file) =>
													void actions.shapeImageWatermark(shape, file)
												}
												boundsOf={(id) => {
													const box = boxes.current.find(
														(b) => b.segment_id === id,
													);
													return box ? boundsOf(box) : undefined;
												}}
												empty={
													<ProjectDetails
														doc={doc}
														path={s?.display_path ?? s?.path}
														fullPath={s?.path}
														onModify={() => setSettingsOpen(true)}
													>
														<GuideFields
															doc={doc}
															editor={editor}
															ask={guideAsk}
														/>
													</ProjectDetails>
												}
											/>
										</FocusScope>
									</ActionPanel>
								)}
								{/* the panels' edges sit in the grid, not in the panels: the panels clip what pokes out */}
								{leftShown && !(shownArrangement === "tall" && !rightShown) ? (
									<Resizer
										className="pane-edge-left"
										pane={() => leftPane.current}
										edge="right"
										limits={leftRange}
										onSize={setLeftWidth}
										label="왼쪽 패널 너비"
										testId="left-resizer"
									/>
								) : null}
								{shownArrangement === "wide" && rightShown ? (
									<Resizer
										className="pane-edge-right"
										pane={() => rightPane.current}
										edge="left"
										limits={rightRange}
										onSize={setRightWidth}
										label="속성 패널 너비"
										testId="right-resizer"
									/>
								) : null}
								{shownArrangement === "tall" && (leftShown || rightShown) ? (
									<Resizer
										className="pane-edge-preview"
										pane={() => previewPane.current}
										edge="left"
										limits={previewRange}
										onSize={(width) =>
											beside.length > 0
												? setBesideDrag({ count: beside.length, width })
												: setPreviewWidth(width)
										}
										label="미리보기 너비"
										testId="preview-resizer"
									/>
								) : null}
								<div
									id={PANEL_IDS.timeline}
									className="workspace-timeline"
									hidden={!timelineOpen}
									ref={timelinePane}
									data-framed={framed ? "1" : undefined}
									style={
										timelineHeight ? { height: timelineHeight } : undefined
									}
								>
									<Resizer
										pane={() => timelinePane.current}
										edge="top"
										limits={() => timelineLimits(window.innerHeight)}
										onSize={setTimelineHeight}
										label="타임라인 높이"
										testId="timeline-resizer"
									/>
									<Timeline
										pairedWorkspace={pairedWorkspace}
										projectId={projectId}
										doc={doc}
										playback={playback}
										selection={selection}
										editor={editor}
										onSplit={actions.split}
										onDelete={actions.remove}
										onDeleteSide={actions.removeSide}
										onDropFiles={(files, at, where) =>
											void actions.importFiles(files, at, where)
										}
										onDropAssets={(ids, at, where) =>
											void actions.insertBin(ids, at, where)
										}
										onDropText={(subtitle, at) => actions.text(subtitle, at)}
										clipboard={clipboard}
										onMenuAction={(id, target) =>
											void runMenuAction(id, target, menuDeps)
										}
									/>
								</div>
							</div>
							{/* the window belongs to the toolbar's canvas size button too, so it is not inside the 속성 panel: a
						    modal window in a folded panel is never drawn (#1663) */}
							{projectSettings}
						</main>
					) : view.status === "loading" && !view.error ? (
						<SkeletonScreen label="문서를 불러오는 중" />
					) : null}
				</div>
				{/* last in the page, so last for F6; in a narrow window this draws the drawer instead */}
				{aiAllowed && doc && (
					<AiDockColumn
						className="editor-ai-column"
						paneRef={aiPane}
						{...aiProps}
						edge={
							<Resizer
								pane={() => aiPane.current}
								edge="left"
								limits={() => editorAiLimits(window.innerWidth)}
								onSize={setAiWidth}
								label="AI 작업실 너비"
								testId="editor-ai-resizer"
							/>
						}
					/>
				)}
			</div>
		</DraftChecksProvider>
	);
}

/** The name a segment shows on the timeline: its asset's name, else its kind. */
function segmentName(doc: VideoDocument, segmentId: string): string {
	for (const t of doc.tracks)
		for (const x of t.segments)
			if (x.id === segmentId) {
				const asset = doc.assets.find((a) => a.id === x.asset_id);
				const text = asset?.props.text;
				return typeof text === "string" && text
					? text
					: (asset?.name ?? x.kind);
			}
	return segmentId;
}
