// A project editor always talks to its own Pi session. The dashboard also supports a local conversation before there is a project.
import {
	agentName,
	isPaidApproval,
	PI_AGENT_MAX_PROMPT_LENGTH,
	type PiAgentAction,
	piAgentActionLabel,
} from "@fishcut/core/agent";
import { documentDuration, type VideoDocument } from "@fishcut/core/document";
import {
	type Dispatch,
	type FormEvent,
	Fragment,
	type ReactNode,
	type SetStateAction,
	type UIEvent,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { daemon, type ProjectSummary, type PromptAbout } from "@/shared/api";
import { canViewSkills } from "@/shared/api/skills.ts";
import {
	formatTime,
	openSettings,
	openSkillSettings,
	standsOver,
	useSettingsSection,
} from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	Button,
	CloseIcon,
	Dialog,
	FilmIcon,
	glass,
	InfoIcon,
	LoaderIcon,
	MoreIcon,
	PathText,
	PlusIcon,
	Popover,
	RefreshIcon,
	SettingsIcon,
	SparklesIcon,
	StopIcon,
	thickGlass,
	underGlass,
} from "@/shared/ui";
import { AgentModelPicker } from "@/shared/ui/AgentModelPicker.tsx";
import { AgentThinkingPicker } from "@/shared/ui/AgentThinkingPicker.tsx";
import { PermissionModePicker } from "@/shared/ui/PermissionModePicker.tsx";
import { Select } from "@/shared/ui/Select.tsx";
import { modelNote } from "../lib/model-note.ts";
import { EDIT_STARTERS, hasFootage, PLAN_STARTERS } from "../lib/starters.ts";
import type { AgentActivity } from "../model/agent-activity.ts";
import { type StartWords, sendFirstWords } from "../model/start-words.ts";
import type { AiDockController } from "../model/use-ai-dock.ts";
import { useConversation } from "../model/use-conversation.ts";
import {
	remoteAiGated,
	useRemoteAiAccess,
} from "../model/use-remote-ai-access.ts";
import { type Inputs, inputKeyOf } from "../model/workspace-input.ts";
import { AgentApproval } from "./AgentApproval.tsx";
import s from "./AiDock.module.css";
import { AiDockLocked } from "./AiDockLocked.tsx";
import { AssistantReply } from "./AssistantReply.tsx";
import { ConversationNavigation } from "./ConversationNavigation.tsx";
import { ProjectSources } from "./ProjectSources.tsx";
import { SkeletonTalk } from "./SkeletonTalk.tsx";
import { LookedCuts, TemplateProposal } from "./TemplateProposal.tsx";
import { useSkillPicker } from "./useSkillPicker.tsx";

/** The dock's element id: the toolbar button's `aria-controls`. */
export const AI_DOCK_ID = "ai-dock";
const TITLE_ID = "ai-dock-title";
const INFO_ID = "ai-dock-info";
// the head, what it opens under itself and the prompt float over the conversation
const overHead = standsOver("--dock-head");
const overBelow = standsOver("--dock-below");
/** What is said over the prompt floats with it, on a glass of its own. */
const noteClass = (own: string | undefined) => `${own} ${s.said} ${thickGlass}`;
const ACTION_STATUS: Record<PiAgentAction["status"], string> = {
	running: "진행 중",
	done: "완료",
	failed: "실패",
};

export type { AgentWorkspaceInput } from "../model/workspace-input.ts";

/** The videos the start window listed last: the dock's project list is the page's list, so the two never differ. */
export interface AiDockProjects {
	/** Null until the page has read the list. */
	rows: ProjectSummary[] | null;
	error: string | null;
}

/**
 * Where the dock is drawn. `panel`: a column beside the page, or a drawer over a narrow window (the dock's `drawer`).
 * `hero`: the home's start, a workspace conversation that moves to the panel once Pi creates a project. A phone's pages
 * draw the conversation themselves (`PhoneConversation`).
 * `view`: 영상 분석 (#2542), a start window view whose middle is the conversation; `AiDockProps.view` has its words.
 */
export type AiDockPlacement = "panel" | "hero" | "view";

/** What 영상 분석 puts around the conversation that is its page (`placement="view"`, #2542). */
export interface AiDockView {
	/** The view's toolbar, with the conversation's own tools (대화 기록, 새 대화, the menu) in it. */
	toolbar(tools: ReactNode): ReactNode;
	/** The question over the prompt while there is no conversation. */
	heading: string;
	/** The prompt's name, and its hint before and after there is a project. */
	label: string;
	hint: { start: string; project: string };
	/** Whether these first words start a project: the send button says so. */
	starts(text: string): boolean;
	/**
	 * Takes the first words of a conversation that has no project. A project: the conversation goes on in it, and the
	 * words are sent there, kept in its prompt for the person to send, or dropped. Nothing: they are an ordinary
	 * prompt. It throws what to say beside the prompt, which then has the words back.
	 */
	start: StartWords;
}

/**
 * What the conversation is about when the page beside the dock has picked something: a video of 지표 (#2658) or a post
 * attached on 레퍼런스 찾기 (#2660).
 */
export interface AiDockSubject {
	/** Stands at the top of the conversation. */
	lead: ReactNode;
	/** The input of its own conversation, without a project; absent once it went on in a project. */
	inputKey?: string | undefined;
	/** What its prompts say it is about. */
	about?: PromptAbout | undefined;
	/** Asked in the empty prompt of its own conversation. */
	placeholder: string;
	/** Said instead of the conversation, where this window can have none about it. */
	unavailable?: string | undefined;
	/** Why nothing can be said in this conversation for now; what is typed waits. */
	hold?: string | undefined;
	/** True once: the prompt takes the focus. */
	takeFocus?(): boolean;
}

/** Something the screen itself says in a conversation, after its first `at` messages. It is no words of the model. */
export interface AiDockNote {
	at: number;
	node: ReactNode;
}

export interface AiDockProps {
	placement?: AiDockPlacement;
	/** Required by `placement="view"`. */
	view?: AiDockView;
	/**
	 * The name the conversation without a project is kept under. Unset: the one the home's start and the dock share. A
	 * page whose first words mean something else (영상 분석) has its own, so neither shows the other's prompt.
	 */
	slot?: string;
	workspacePhone?: boolean;
	/**
	 * The page is on the remote address (Tailscale, #2135). The daemon answers the dock there only for a device of the
	 * Mac's tailnet login that the Mac allowed (#2155), so the dock asks first (`GET /api/tailnet/device`) and shows a
	 * notice until it may open. It refuses a new project and the default-model write: with no video chosen the dock
	 * asks for one and has no prompt, and the model settings button is not drawn. A paired phone (`workspacePhone`) is
	 * not gated: its own port answers by the phone's AI switch.
	 */
	remote?: boolean;
	editorProject?: VideoDocument;
	/** The editor's project is an 분석 프로젝트 (its page read the summary; the start window's dock reads it itself). */
	analysis?: boolean;
	dock: AiDockController;
	/** The prompt, model and error of each project's conversation (and of the new one, under `undefined`); the app keeps it. */
	inputs: Inputs;
	setInputs: Dispatch<SetStateAction<Inputs>>;
	/** The requests in flight; the app keeps them, so a panel that was closed and opens again still knows them. */
	activity: AgentActivity;
	/** The start window's list of videos (the page reads it; a rename, a take-out and a new project reach the dock here). */
	projects?: AiDockProjects;
	/** Ask the page to read the list again. */
	onReload?(): void;
	/** The person chose a project in the dock's list. */
	onProject?(id: string): void;
	/** The 분석 프로젝트 the daemon has open, for the way from a 출처 to its analysis; the editor's dock reads them itself. */
	analyses?: readonly ProjectSummary[];
	/** Goes to the analysis of a 출처 (영상 분석, #2542). */
	onAnalysis?(projectId: string): void;
	/** The dock made a project: the lists beside it are out of date. */
	onCreated?(id: string): void;
	onOpenEditor?(id: string): void;
	subject?: AiDockSubject | undefined;
	note?: AiDockNote | undefined;
	/** The start window's conversations that answer now (`ConversationOptions.busyThreads`). */
	busyThreads?: readonly string[] | undefined;
	/** A turn of the shown conversation was started or seen running. */
	onTurn?:
		| ((projectId: string | undefined, conversationId: string) => void)
		| undefined;
	/**
	 * The column is sliding shut (#2116): draw the panel one more moment although the dock is closed. `AiDockColumn` sets it
	 * for the length of the slide; a closed dock is nothing after that.
	 */
	closing?: boolean;
}

/** The dock when it is open; nothing when it is closed (a closed dock reads nothing from the daemon). */
export function AiDock(props: AiDockProps) {
	const { projectId, conversationId } = props.dock;
	const shown =
		props.dock.open || props.closing === true || props.placement === "hero";
	// the remote address answers the dock only for a device the Mac allowed (#2155): ask first, draw the dock after
	const gated = remoteAiGated(props);
	const access = useRemoteAiAccess(gated && shown);
	const inputKey =
		props.subject?.inputKey ??
		(projectId ? inputKeyOf(projectId, conversationId) : props.slot);
	function selectThread(project: string, thread: string) {
		if (props.editorProject && project !== projectId) return;
		props.dock.setConversation(project, thread);
		if (project !== projectId) props.onProject?.(project);
	}
	if (!shown) return null;
	if (access.state !== "allowed") {
		const locked = (
			<AiDockLocked
				access={access}
				dock={props.dock}
				editor={props.editorProject !== undefined}
				page={props.placement === "view"}
				id={AI_DOCK_ID}
				titleId={TITLE_ID}
				lead={props.subject?.lead}
			/>
		);
		return props.view ? (
			<div className={s.view}>
				{props.view.toolbar(null)}
				{locked}
			</div>
		) : (
			locked
		);
	}
	return (
		<OpenDock
			key={inputKey ?? "new-project"}
			{...props}
			conversationId={conversationId}
			inputKey={inputKey}
			onSelectThread={selectThread}
		/>
	);
}

type OpenDockProps = AiDockProps & {
	conversationId: string | undefined;
	inputKey: string | undefined;
	onSelectThread(projectId: string, conversationId: string): void;
};

function OpenDock({
	placement = "panel",
	view,
	slot,
	workspacePhone = false,
	remote = false,
	conversationId,
	inputKey,
	onSelectThread,
	editorProject,
	analysis = false,
	dock,
	inputs,
	setInputs,
	activity,
	projects: projectList,
	onReload,
	onProject,
	analyses,
	onAnalysis,
	onCreated,
	onOpenEditor,
	closing = false,
	subject,
	note,
	busyThreads,
	onTurn,
}: OpenDockProps) {
	const { projectId } = dock;
	const hero = placement === "hero";
	const drawer = placement === "panel" && dock.drawer;
	const promptId = useId();
	const problemId = useId();
	const projects = projectList?.rows,
		projectError = projectList?.error;
	const editor = editorProject !== undefined;
	const [info, setInfo] =
		useState<Awaited<ReturnType<typeof daemon.getProject>>>();
	const [infoOpen, setInfoOpen] = useState(false);
	const composing = useRef(false);
	const { adopt } = dock;
	const created = useCallback(
		(id: string) => {
			onCreated?.(id);
			adopt(id);
		},
		[onCreated, adopt],
	);
	const {
		thread,
		input,
		patchInput,
		updateInput,
		agent,
		agentError,
		problem,
		running,
		pending,
		otherRunning,
		models,
		explicit,
		selectedModel,
		modelId,
		defaultLabel,
		availableThinking,
		inheritedThinking,
		explicitThinking,
		permissionMode,
		setPermissionMode,
		tooLong,
		attach,
		pasteAttach,
		canSend,
		send,
		steer,
		cancel,
		refresh,
		refreshed,
	} = useConversation({
		projectId,
		conversationId,
		inputKey,
		slot,
		// the remote address asks for a video first; an editor always has one
		startsVideo: !remote && !editor,
		workspacePhone,
		inputs,
		setInputs,
		activity,
		onReload,
		onCreated: created,
		about: subject?.about,
		busyThreads,
		onTurn,
	});
	const transcript = useRef<HTMLDivElement>(null);
	// a picked video's own conversation opens at its card; any other follows its newest message
	const followsEnd = !subject?.inputKey;
	const followLatest = useRef(followsEnd);
	const [awayFromLatest, setAwayFromLatest] = useState(false);
	const field = useRef<HTMLTextAreaElement>(null);
	const talked = !!agent?.messages.length;
	// the prompt grows with its words: a conversation read at its end stays there
	const overFoot = useMemo(
		() =>
			standsOver("--over-foot", () => {
				const list = transcript.current;
				if (talked && list && followLatest.current)
					list.scrollTop = list.scrollHeight;
			}),
		[talked],
	);
	const drawerPanel = useRef<HTMLElement>(null);
	useEffect(() => {
		const viewport = window.visualViewport;
		const panel = drawerPanel.current;
		if (!drawer || !viewport || !panel) return;
		const resize = () => {
			panel.style.setProperty("--visible-height", `${viewport.height}px`);
			panel.style.setProperty("--visible-top", `${viewport.offsetTop}px`);
		};
		resize();
		viewport.addEventListener("resize", resize);
		viewport.addEventListener("scroll", resize);
		return () => {
			viewport.removeEventListener("resize", resize);
			viewport.removeEventListener("scroll", resize);
		};
	}, [drawer]);
	const noVideos = !editor && (projectError || !projects?.length);
	const { draft } = input;
	// 영상 분석 before its link: the prompt may start an analysis instead of a conversation
	const starting = view !== undefined && !projectId;
	const project = info?.project.id === projectId ? info : undefined;
	const paidApproval =
		!!agent?.pending_approval && isPaidApproval(agent.pending_approval);
	// 영상 분석 shows no 권한 모드 and no permission request (#2572): an 분석 프로젝트 has none, and a conversation begun without
	// a link is in the default mode and `unattended` (`sendFirstWords`), so the daemon answers for the person
	const waiting = view && !paidApproval ? undefined : agent?.pending_approval;
	const canSteer =
		running && !remote && !workspacePhone && !agent?.pending_approval;
	const hasSettings = useSettingsSection() !== null;
	const localSkills = !remote && !workspacePhone && canViewSkills();
	function editDraft(draft: string) {
		// a refused link is judged again when it is sent again: its sentence goes with the words it was about
		patchInput({
			draft,
			sent: undefined,
			...(starting ? { error: undefined } : {}),
		});
	}
	const skills = useSkillPicker(
		field,
		draft,
		editDraft,
		localSkills && !closing && !hasSettings && !agent?.pending_approval,
	);
	const { setOpen, takeFocusRequest } = dock;

	// A person who opened the dock types next: the cursor goes to the prompt. A drawer puts it on the close button
	// instead (Dialog's own first focus), and a dock that is open from the start never takes the focus. A column that
	// is sliding shut (`closing`) is not asked: a person who opens it again before it is gone is.
	// The home's start and 영상 분석 take it when the app asked for it (a skill was chosen for them, a link was sent),
	// with the cursor after the words that are there.
	useEffect(() => {
		const prompt = field.current;
		if (closing || !takeFocusRequest() || drawer) return;
		prompt?.focus({ preventScroll: true });
		if (placement !== "panel")
			prompt?.setSelectionRange(prompt.value.length, prompt.value.length);
	}, [placement, drawer, closing, takeFocusRequest]);

	// Escape closes a drawer. A column is not a transient layer: Escape there belongs to whatever else is open, so the
	// window's key handler is only for the drawer (Dialog handles Escape itself unless a field has the focus).
	useEffect(() => {
		if (!drawer) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				event.key !== "Escape" ||
				hasSettings ||
				(event.target instanceof Element &&
					event.target.closest(
						"[data-agent-model-picker], [data-agent-skill-picker]",
					)) ||
				event.defaultPrevented ||
				composing.current ||
				event.isComposing
			)
				return;
			event.preventDefault();
			setOpen(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [drawer, hasSettings, setOpen]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: another project starts at its newest message.
	useEffect(() => {
		followLatest.current = followsEnd;
		setAwayFromLatest(false);
	}, [projectId]);

	// after the drawer has put the focus on its close button, when this is a drawer
	useEffect(() => {
		if (subject?.takeFocus?.()) field.current?.focus({ preventScroll: true });
	}, [subject]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a manual retry also refreshes the project facts.
	useEffect(() => {
		if (!projectId || running || pending || (editor && !infoOpen)) return;
		return whileLive(daemon.getProject(projectId), setInfo, () =>
			setInfo(undefined),
		);
	}, [editor, infoOpen, projectId, running, pending, refreshed]);

	// A completed response stays visible without moving focus from the composer.
	useEffect(() => {
		if (!agent || !transcript.current || !followLatest.current) return;
		const list = transcript.current;
		list.scrollTop = list.scrollHeight;
	}, [agent]);

	const held = subject?.hold;
	// Pi reads an attachment's name and asset ID, never the picture. A video is made with it, an analysis has no use for it
	const attaches =
		projectId !== undefined && !view && !analysis && !project?.project.analysis;

	/** The first words of 영상 분석. False as in `send`. */
	const startView = ({ start }: AiDockView): boolean =>
		canSend(draft) &&
		sendFirstWords({
			start,
			draft,
			conversation: thread,
			slot,
			model: input.model,
			thinkingLevel: input.thinkingLevel,
			updateInput,
			activity,
			conversationOf: dock.conversationOf,
			onProject,
		});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (composing.current || held) return;
		const went = canSteer ? steer() : starting ? startView(view) : send();
		if (!went) return;
		followLatest.current = true;
		field.current?.focus();
	};

	/** 「템플릿 만들기」 (#2542). Either answer may mean that the conversation has moved on, so it is read again. */
	const makeTemplateSkill = async (id: string) => {
		if (!projectId) return;
		try {
			await daemon.makeTemplateSkill(projectId, id, thread);
			onReload?.();
		} finally {
			refresh();
		}
	};

	const sendName = starting && view.starts(draft) ? "분석 시작" : "전송";
	const modelHint = modelNote(
		{ models, explicit, selectedModel, modelId },
		!workspacePhone && !remote,
	);
	const selected =
		project?.project ?? projects?.find((item) => item.id === projectId);
	const editorHref = projectId ? `#/p/${encodeURIComponent(projectId)}` : "";
	const messages = agent?.messages ?? [];
	const actions = agent?.actions ?? [];
	const recentAction = actions.at(-1);
	// 영상 분석 shows the words at once: its first ones stand alone until the daemon has made the analysis
	const sentNow = view && (pending || !agent) ? input.sent?.trim() : undefined;

	const starters = (
		hasFootage(editorProject ?? project?.doc) ? EDIT_STARTERS : PLAN_STARTERS
	).map(({ label, prompt }) => (
		<button
			type="button"
			key={label}
			className={s.starter}
			onClick={() => {
				patchInput({ draft: prompt, sent: undefined });
				field.current?.focus({ preventScroll: true });
			}}
		>
			{label}
		</button>
	));
	const idle =
		!draft && !problem && !running && !pending && !agent?.pending_approval;
	// the 프로젝트 정보 list after the folder (read only while it is open): each fact is a name and its value
	const facts: [string, string | number][] = [];
	if (infoOpen && selected) {
		if (project) {
			const { canvas, tracks, assets } = project.doc;
			facts.push(
				["캔버스", `${canvas.width} × ${canvas.height}`],
				["길이", formatTime(documentDuration(project.doc))],
				["트랙", tracks.length],
				["에셋", assets.length],
			);
		}
		if (localSkills && selected.frame) {
			facts.push(["화면 틀", selected.frame]);
			if (selected.style) facts.push(["대본 스타일", selected.style]);
		}
		if (Array.isArray(selected.undo))
			facts.push(["편집 기록", selected.undo.length]);
	}

	const composer = (
		<form
			ref={hero ? undefined : overFoot}
			className={s.composer}
			onSubmit={submit}
		>
			{problem ? (
				<div className={noteClass(s.error)} role="alert" id={problemId}>
					<span>{problem}</span>
				</div>
			) : null}
			{tooLong && (
				<p className={noteClass(s.error)} role="status">
					프롬프트는 {PI_AGENT_MAX_PROMPT_LENGTH.toLocaleString("ko-KR")}
					자까지 보낼 수 있습니다.
				</p>
			)}
			{modelHint && (
				<p role="status" className={noteClass(s.modelHint)}>
					{modelHint}
				</p>
			)}
			<div className={`${s.composeBox} ${glass}`}>
				<label className={s.srOnly} htmlFor={promptId}>
					{view?.label ?? "프롬프트"}
				</label>
				<textarea
					id={promptId}
					className={s.prompt}
					readOnly={paidApproval}
					ref={field}
					value={draft}
					aria-describedby={problem ? problemId : undefined}
					aria-invalid={(starting && !!input.error) || undefined}
					{...skills.controls}
					onSelect={(event) => {
						if (skills.inline && !composing.current)
							skills.suggest(event.currentTarget);
					}}
					onChange={(event) => {
						editDraft(event.currentTarget.value);
						if (!composing.current) skills.suggest(event.currentTarget);
					}}
					onCompositionStart={() => {
						composing.current = true;
					}}
					onCompositionEnd={(event) => {
						composing.current = false;
						skills.suggest(event.currentTarget);
					}}
					onPaste={attaches ? pasteAttach : undefined}
					onKeyDown={(event) => {
						if (
							composing.current ||
							event.nativeEvent.isComposing ||
							event.keyCode === 229
						)
							return;
						if (skills.inline) skills.keys(event);
						if (
							event.defaultPrevented ||
							event.key !== "Enter" ||
							event.shiftKey
						)
							return;
						event.preventDefault();
						event.currentTarget.form?.requestSubmit();
					}}
					placeholder={
						canSteer
							? "진행 중인 응답에 추가 지시 보내기 (Enter)"
							: view
								? view.hint[projectId ? "project" : "start"]
								: hero
									? "만들 영상을 설명하세요. 예: 제품 소개 쇼츠를 20초로 구성해 줘"
									: subject?.inputKey
										? subject.placeholder
										: projectId
											? "무엇을 바꿀까요?"
											: "예: 제품 소개 영상을 20초로 구성해 줘"
					}
					rows={hero ? 3 : 1}
				/>
				<div className={s.composerTools}>
					{attaches && (
						<label
							className={s.attach}
							title={input.importing ? "가져오는 중" : "사진 또는 영상 첨부"}
							data-busy={input.importing || undefined}
						>
							{input.importing ? <LoaderIcon spinning /> : <PlusIcon />}
							<input
								type="file"
								accept="image/*,video/*"
								aria-label="사진 또는 영상 첨부"
								disabled={
									input.importing || pending || !!agent?.pending_approval
								}
								onChange={(event) => {
									const file = event.currentTarget.files?.[0];
									event.currentTarget.value = "";
									if (file) void attach(file);
								}}
							/>
						</label>
					)}
					{models?.models.length ? (
						<AgentModelPicker
							compact
							glass
							label="모델"
							automatic="기본값 사용"
							effective={defaultLabel ?? "미설정"}
							models={models.models}
							providers={models.providers}
							value={explicit ?? ""}
							disabled={running || pending || !!agent?.pending_approval}
							onChange={(id) => patchInput({ model: id || null })}
						/>
					) : (
						<span className={s.status} role="status">
							{models ? (
								"연결한 모델이 없습니다"
							) : agentError ? (
								"모델을 읽지 못했습니다"
							) : (
								<span className={s.waiting}>
									<LoaderIcon spinning inline size={12} /> 모델 불러오는 중
								</span>
							)}
						</span>
					)}
					{(availableThinking.length > 1 || explicitThinking) && (
						<AgentThinkingPicker
							compact
							glass
							label="추론 강도"
							testId="ai-thinking-picker"
							automatic="기본값 사용"
							effective={inheritedThinking}
							levels={availableThinking}
							value={explicitThinking ?? ""}
							disabled={running || pending || !!agent?.pending_approval}
							onChange={(level) => patchInput({ thinkingLevel: level || null })}
						/>
					)}
					{permissionMode && !view && (
						<PermissionModePicker
							compact
							glass
							label="권한 모드"
							testId="ai-permission-mode"
							value={permissionMode}
							// the first choice makes the conversation
							busy={pending || !!held}
							onChange={(mode) => void setPermissionMode(mode)}
						/>
					)}
					{skills.picker}
					{!workspacePhone && !remote && (
						<button
							type="button"
							className="chrome-button"
							onClick={() => openSettings("providers")}
							aria-label="AI 모델 설정"
							title="AI 모델 설정"
						>
							<SettingsIcon />
						</button>
					)}
					{running ? (
						<>
							{canSteer && draft.trim() && (
								<button
									type="submit"
									className={s.send}
									data-testid="ai-steer-send"
									aria-label="추가 지시 보내기"
									title="진행 중인 응답에 추가 지시 보내기 (Enter)"
									disabled={pending || input.importing || tooLong || !!held}
								>
									<ArrowUpIcon size={16} />
								</button>
							)}
							<button
								type="button"
								className={s.send}
								data-kind="stop"
								aria-label="중지"
								title="중지"
								disabled={pending}
								onClick={() => void cancel()}
							>
								<StopIcon size={12} />
							</button>
						</>
					) : (
						<button
							type="submit"
							className={s.send}
							aria-label={pending ? `${sendName} 중` : sendName}
							title={pending ? `${sendName} 중` : `${sendName} (Enter)`}
							disabled={
								pending ||
								input.importing ||
								otherRunning ||
								!!held ||
								!!agent?.pending_approval ||
								!draft.trim() ||
								tooLong ||
								!modelId
							}
						>
							{pending ? <LoaderIcon spinning /> : <ArrowUpIcon size={16} />}
						</button>
					)}
				</div>
			</div>
		</form>
	);

	const noteAt = note ? Math.min(note.at, messages.length) : -1;
	const noted = note ? (
		<li key="note" className={s.message}>
			{note.node}
		</li>
	) : null;
	const messageLog = (
		<div aria-label="대화" role="log">
			<ol className={s.messages}>
				{messages.map((message, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: the agent protocol returns an ordered transcript without message IDs.
					<Fragment key={`${projectId}-${message.role}-${index}`}>
						{index === noteAt ? noted : null}
						<li className={s.message} data-role={message.role}>
							<strong
								className={
									message.role === "user" || view ? s.srOnly : s.author
								}
							>
								{message.role === "user" ? (
									"나"
								) : (
									<>
										<SparklesIcon size={13} /> {agentName(message.by)}
									</>
								)}
							</strong>
							{message.role === "assistant" ? (
								<AssistantReply text={message.text} />
							) : (
								<>
									<p>{message.text}</p>
									{localSkills && !!message.skills_read?.length && (
										<div className={s.skillsRead} data-testid="ai-skills-read">
											<span>읽은 스킬</span>
											{message.skills_read.map((name) => (
												<button
													type="button"
													key={name}
													onClick={() => openSkillSettings(name)}
													title="스킬 설정 열기"
												>
													@{name}
												</button>
											))}
										</div>
									)}
								</>
							)}
						</li>
						{/* a remote address may not read these pictures yet (#2520) */}
						{localSkills && message.cuts && (
							<li className={s.message} data-role="assistant">
								<LookedCuts cuts={message.cuts} />
							</li>
						)}
					</Fragment>
				))}
				{noteAt === messages.length ? noted : null}
				{sentNow && (
					<li className={s.message} data-role="user">
						<strong className={s.srOnly}>나</strong>
						<p>{sentNow}</p>
					</li>
				)}
			</ol>
		</div>
	);
	const approval = (
		<AgentApproval
			projectId={projectId}
			conversationId={thread}
			approval={waiting}
			waiting={agent?.approvals_waiting}
			field={field}
			editor={
				editor || view
					? undefined
					: {
							href: editorHref,
							open:
								onOpenEditor && projectId
									? () => onOpenEditor(projectId)
									: undefined,
						}
			}
			onResolved={(notRecorded) => {
				// the card goes away with the request: why nothing was recorded is said over the prompt
				if (notRecorded) patchInput({ error: notRecorded });
				refresh();
			}}
		/>
	);
	const working = running && !waiting;
	const follow = (event: UIEvent<HTMLDivElement>) => {
		const el = event.currentTarget;
		followLatest.current =
			el.scrollHeight - el.clientHeight - el.scrollTop < 40;
		setAwayFromLatest(!followLatest.current);
	};
	// A workspace conversation stays here until Pi creates a project.
	if (hero)
		return (
			<section
				className={s.hero}
				aria-label="새 영상 시작"
				data-ai-hero=""
				data-started={talked || running ? "true" : "false"}
				data-testid="ai-hero"
			>
				{(messages.length > 0 || running) && (
					<div
						className={`${s.thread} selectable`}
						ref={transcript}
						onScroll={follow}
					>
						{messageLog}
						{approval}
						{working && (
							<p role="status" className={s.working}>
								<span aria-hidden="true" />
								{agentName(agent?.by)} 작업 중
							</p>
						)}
					</div>
				)}
				{composer}
				<div className={s.heroStarters}>
					{idle && starters}
					<ConversationNavigation
						projectId={undefined}
						conversationId={undefined}
						editor={false}
						projects={projects}
						busy={pending}
						historyOnly
						onSelect={onSelectThread}
					/>
				</div>
			</section>
		);

	// with something picked the head is its name and the way out: no other video, conversation or project is chosen here
	const scope =
		editor || subject ? (
			<h2 id={TITLE_ID} className={s.title}>
				<SparklesIcon /> AI 작업실
			</h2>
		) : (
			<>
				<h2 id={TITLE_ID} className={s.srOnly}>
					AI 작업실
				</h2>
				<label className={s.scope} htmlFor="ai-dock-project">
					<span className={s.srOnly}>영상</span>
					<Select
						id="ai-dock-project"
						aria-label="영상"
						className={s.project}
						value={projectId ?? ""}
						disabled={pending || !projects?.length}
						onPick={(next) => onProject?.(next)}
					>
						<option value="" disabled>
							{remote ? "영상 고르기" : "새 영상"}
						</option>
						{selected && !projects?.some((item) => item.id === selected.id) && (
							<option value={selected.id}>{selected.name}</option>
						)}
						{projects?.map((item) => (
							<option key={item.id} value={item.id}>
								{item.name}
							</option>
						))}
					</Select>
				</label>
			</>
		);

	const tools = (
		<>
			<ConversationNavigation
				projectId={projectId}
				conversationId={conversationId}
				editor={editor || view !== undefined}
				projects={projects}
				busy={pending || running || otherRunning || !!agent?.pending_approval}
				onSelect={(project, thread) => {
					if (
						project === projectId &&
						thread === (conversationId ?? "default")
					) {
						refresh();
					} else onSelectThread(project, thread);
				}}
			/>
			<Popover glass face={<MoreIcon size={18} />} label="AI 작업실 메뉴">
				{(close) => (
					<div className={s.menu}>
						<button
							type="button"
							className={s.menuItem}
							disabled={pending || running}
							onClick={() => {
								close();
								refresh();
								onReload?.();
							}}
						>
							<RefreshIcon /> AI 상태 새로 고침
						</button>
						<button
							type="button"
							className={s.menuItem}
							aria-expanded={infoOpen}
							aria-controls={infoOpen ? INFO_ID : undefined}
							onClick={() => {
								close();
								setInfoOpen((value) => !value);
							}}
						>
							<InfoIcon /> 프로젝트 정보
						</button>
						{!editor && !view && projectId && (
							<a
								className={s.menuItem}
								href={editorHref}
								onClick={
									onOpenEditor
										? (e) => {
												e.preventDefault();
												close();
												onOpenEditor(projectId);
											}
										: undefined
								}
							>
								<FilmIcon /> 캔버스와 타임라인
							</a>
						)}
					</div>
				)}
			</Popover>
		</>
	);

	const infoPanel = infoOpen && (
		<section
			className={view ? s.info : `${s.info} ${thickGlass}`}
			id={INFO_ID}
			aria-label="프로젝트 정보"
			data-testid="ai-dock-info"
		>
			{selected ? (
				<dl className={s.facts}>
					{!workspacePhone && (
						<>
							<dt>폴더</dt>
							<dd>
								<PathText path={selected.display_path ?? selected.path} />
							</dd>
						</>
					)}
					{facts.map(([name, value]) => (
						<Fragment key={name}>
							<dt>{name}</dt>
							<dd>{value}</dd>
						</Fragment>
					))}
				</dl>
			) : subject ? null : (
				<p className={s.note}>
					{editor
						? "프로젝트 정보를 불러올 수 없습니다. 새로 고침으로 다시 확인하세요."
						: "영상을 고르면 폴더와 길이가 보입니다."}
				</p>
			)}
			{selected && !view && (
				<ProjectSources
					project={selected}
					analyses={analyses}
					onAnalysis={onAnalysis}
				/>
			)}
			{actions.length > 0 && (
				<section
					className={s.activity}
					aria-labelledby="ai-dock-activity-title"
				>
					<h3 id="ai-dock-activity-title">최근 작업</h3>
					<ul>
						{actions.map((action) => (
							<li key={action.id}>
								<span>{piAgentActionLabel(action)}</span>
								<span data-status={action.status}>
									{ACTION_STATUS[action.status]}
								</span>
							</li>
						))}
					</ul>
				</section>
			)}
		</section>
	);

	const conversation = (
		<>
			<div
				className={`${s.thread} ${underGlass} selectable`}
				ref={transcript}
				onScroll={follow}
			>
				{subject?.lead}
				{subject?.unavailable ? (
					<p className={s.note}>{subject.unavailable}</p>
				) : messages.length > 0 || sentNow || note ? (
					messageLog
				) : (projectId || (subject && thread && !pending)) &&
					!agent &&
					!agentError ? (
					// a video's conversation that is being sent its first words has nothing to stand in for
					<SkeletonTalk />
				) : subject ? null : view ? (
					idle && (
						<p className={s.empty} role="status">
							아직 대화 없음
						</p>
					)
				) : idle && !projectId && remote ? (
					<div className={s.intro}>
						<h3>어떤 영상을 다듬을까요?</h3>
						<p>
							위에서 열린 영상을 고르세요. 새 영상은 Mac의 Fishcut에서 만듭니다.
						</p>
					</div>
				) : idle ? (
					<div className={s.intro}>
						<h3>
							{projectId ? "어디부터 다듬을까요?" : "어떤 영상을 만들까요?"}
						</h3>
						{!projectId && (
							<p>기획부터 대화하고 필요할 때 프로젝트를 만들 수 있습니다.</p>
						)}
						<div className={s.starters}>{starters}</div>
					</div>
				) : null}
				{agent?.template_proposal && (
					<TemplateProposal
						proposal={agent.template_proposal}
						disabled={running || otherRunning || pending}
						onMake={localSkills ? makeTemplateSkill : undefined}
					/>
				)}
				{approval}
				{held ? (
					<p className={s.status} role="status">
						<LoaderIcon spinning inline size={12} /> {held}
					</p>
				) : null}
				{otherRunning && (
					<p className={s.status} role="status">
						<LoaderIcon spinning inline size={12} />{" "}
						{projectId ? "이 영상의 다른 대화에서" : "다른 대화에서"} 응답 중
					</p>
				)}
				{working && (
					<p className={s.working} role="status">
						<span aria-hidden="true" />
						{recentAction?.status === "running"
							? `${agentName(agent?.by)} 작업 중 · ${piAgentActionLabel(recentAction)}`
							: `${agentName(agent?.by)} 작업 중`}
					</p>
				)}
				{actions.length > 0 && !view && (
					<button
						className={s.historyButton}
						type="button"
						onClick={() => setInfoOpen((v) => !v)}
						aria-expanded={infoOpen}
						aria-controls={infoOpen ? INFO_ID : undefined}
					>
						최근 작업 {actions.length}개
					</button>
				)}
			</div>
			{awayFromLatest && messages.length > 0 && (
				<button
					type="button"
					className={`${s.jump} ${glass}`}
					onClick={() => {
						const el = transcript.current;
						if (el) {
							el.scrollTop = el.scrollHeight;
							followLatest.current = true;
							setAwayFromLatest(false);
						}
					}}
				>
					<ArrowDownIcon /> 최근 메시지
				</button>
			)}
		</>
	);

	// 영상 분석: the conversation is the view. Before there is one, its question and the prompt stand in the middle.
	const started = !!projectId || !!thread || pending;
	if (view)
		return (
			<section
				className={s.view}
				id={AI_DOCK_ID}
				aria-label="대화"
				data-started={started}
				data-testid="ai-view"
			>
				{view.toolbar(projectId ? tools : null)}
				{infoPanel}
				{started ? (
					conversation
				) : (
					<h2 className={s.viewHeading}>{view.heading}</h2>
				)}
				{composer}
			</section>
		);

	const body = (
		<>
			<header ref={overHead} className={s.head}>
				{/* beside the head's parts, not around them: the history is glass too and must see the conversation */}
				<span className={`${s.headGlass} ${glass}`} aria-hidden="true" />
				{scope}
				{subject ? null : tools}
				<button
					type="button"
					className="chrome-button"
					aria-label="AI 작업실 닫기"
					title="AI 작업실 닫기"
					data-autofocus
					onClick={() => setOpen(false)}
				>
					<CloseIcon />
				</button>
			</header>
			{((noVideos && !subject) || infoOpen) && (
				<div ref={overBelow} className={s.below}>
					{noVideos && !subject && (
						<div className={`${s.scopeNote} ${thickGlass}`}>
							{projectError ? (
								<div role="alert" className={s.error}>
									<span>{projectError}</span>
									<Button onClick={onReload}>다시 읽기</Button>
								</div>
							) : !projects ? (
								<p role="status" className={s.note}>
									<LoaderIcon spinning inline size={12} /> 영상 불러오는 중
								</p>
							) : (
								<p className={s.note}>열린 영상이 없습니다.</p>
							)}
						</div>
					)}
					{infoPanel}
				</div>
			)}
			{conversation}
			{subject?.unavailable || (remote && !projectId) ? null : composer}
		</>
	);

	// A narrow window: a modal drawer over the page (focus kept inside, Escape and the dimmed side close it, the
	// opener gets the focus back). A wide one: a column beside the page.
	return drawer ? (
		<Dialog
			labelledBy={TITLE_ID}
			onClose={() => setOpen(false)}
			className={s.drawerDialog}
		>
			<section
				ref={drawerPanel}
				className={`${s.dock} ${s.drawer}`}
				id={AI_DOCK_ID}
				data-context={editor ? "editor" : "dashboard"}
				data-testid="ai-dock"
			>
				{body}
			</section>
		</Dialog>
	) : (
		<aside
			className={s.dock}
			tabIndex={editor ? -1 : undefined}
			id={AI_DOCK_ID}
			data-context={editor ? "editor" : "dashboard"}
			aria-labelledby={TITLE_ID}
			data-testid="ai-dock"
		>
			{body}
		</aside>
	);
}
