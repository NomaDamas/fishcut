// 영상 분석 (`#/analysis`, `#/analysis/<id>`, #2542): the start window's view where one video link becomes a template. The
// middle is the conversation itself: the AI 작업실's own (`AiDock` with `placement="view"`), with one prompt for the link
// and for everything said after it. A link makes the video's 분석 프로젝트, or opens the one it has, and goes on in that
// project's conversation; words without a link are an ordinary conversation. Beside it, in the same card, stands what the
// daemon has recorded: the analyses made so far, then the opened one's 출처, template and videos (AnalysisRail).
// What the agent writes is never read for facts here: the rail shows the project summary's fields and nothing else.
import {
	type Dispatch,
	type SetStateAction,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { isAnalysis, splitAnalyses } from "@/entities/project";
import { DaemonError, daemon, type ProjectSummary } from "@/shared/api";
import { Button } from "@/shared/ui";
import {
	type AgentActivity,
	AiDock,
	type AiDockController,
	type AiDockView,
	type Inputs,
	SkeletonTalk,
	withoutConversation,
} from "@/widgets/ai-dock";
import { readAnalysisLink } from "../lib/analysis-link.ts";
import s from "./AnalysisPage.module.css";
import { AnalysisRail } from "./AnalysisRail.tsx";

/** The conversation before there is an analysis: its own, not the home's start prompt (`AiDockProps.slot`). */
const SLOT = "analysis";
const OLD_DAEMON =
	"이 데몬은 영상 분석을 지원하지 않습니다. 앱을 다시 시작하면 새 데몬이 뜹니다";

export interface AnalysisPageProps {
	/** The analysis the address names. */
	id: string | undefined;
	/** Every project the daemon has open, analyses too; null until the first answer. */
	projects: ProjectSummary[] | null;
	/** Why the list could not be read. */
	listError: string | null;
	/** Reads the list again. */
	onReload(): void;
	/** Goes to an analysis, or to the start of a new one. */
	onGo(id: string | undefined): void;
	onOpenProject(project: ProjectSummary): void;
	/** Starts a new video from a template, in the home's start prompt with its skill chosen. */
	onUseTemplate(skill: string): void;
	/** Pi made a video in a conversation without a link: it goes on in that video's own conversation. */
	onVideoMade(projectId: string): void;
	/** The remote address: it makes no project there, so it starts no analysis (#2135). */
	remote: boolean;
	dock: AiDockController;
	inputs: Inputs;
	setInputs: Dispatch<SetStateAction<Inputs>>;
	activity: AgentActivity;
}

export function AnalysisPage({
	id,
	projects,
	listError,
	onReload,
	onGo,
	onOpenProject,
	onUseTemplate,
	onVideoMade,
	remote,
	dock,
	inputs,
	setInputs,
	activity,
}: AnalysisPageProps) {
	const { videos, analyses } = useMemo(
		() => splitAnalyses(projects ?? []),
		[projects],
	);
	// what the daemon answered to a link stands in until the list has it
	const [made, setMade] = useState<ProjectSummary>();
	const current = id
		? (analyses.find((item) => item.id === id) ??
			(made?.id === id && isAnalysis(made) ? made : undefined))
		: undefined;

	// the prompt takes the focus after a move inside this view: the control that made the move is gone then
	const focus = useRef(false);
	const go = (next: string | undefined) => {
		focus.current = true;
		onGo(next);
	};
	const videoMade = useRef(onVideoMade);
	useEffect(() => {
		videoMade.current = onVideoMade;
	}, [onVideoMade]);
	const pinned = useMemo<AiDockController>(
		() => ({
			...dock,
			drawer: false,
			open: true,
			setOpen: () => {},
			projectId: id,
			conversationId: id ? dock.conversationOf(id) : undefined,
			adopt: (made) => videoMade.current(made),
			takeFocusRequest: () => {
				const asked = focus.current;
				focus.current = false;
				return asked;
			},
		}),
		[dock, id],
	);

	const talking = inputs.get(SLOT)?.workspaceConversation !== undefined;
	const [round, setRound] = useState(0);
	const startOver = () => {
		setInputs((now) => withoutConversation(now, SLOT));
		setRound((n) => n + 1);
		go(undefined);
	};

	const view: AiDockView = {
		toolbar: (tools) => (
			<header className="mac-toolbar">
				<h1 className="mac-title">영상 분석</h1>
				<div className="mac-toolbar-actions">
					{tools}
					{(id || talking) && (
						<Button
							data-testid="analysis-new"
							disabled={activity.busy(SLOT)}
							onClick={startOver}
						>
							{remote ? "분석한 영상" : "새 분석"}
						</Button>
					)}
				</div>
			</header>
		),
		heading: "어떤 영상을 템플릿으로 만들까요?",
		label: "링크 또는 메시지",
		hint: {
			start: "Instagram, TikTok, YouTube 링크",
			project: "고칠 점이나 질문",
		},
		starts: (text) => readAnalysisLink(text).kind === "video",
		start: async (text) => {
			const link = readAnalysisLink(text);
			if (link.kind === "none") return undefined;
			if (link.kind === "refused") throw new Error(link.message);
			const { created, project } = await daemon
				.openAnalysis(link.url)
				.catch((error) => {
					// a daemon older than #2541 has no such route
					throw error instanceof DaemonError && error.status === 404
						? new Error(OLD_DAEMON)
						: error;
				});
			setMade(project);
			onReload();
			if (created || link.words)
				return { projectId: project.id, words: "send" };
			// The analysis is there already: it is opened and never started a second time. One nobody has talked in yet
			// (`create --analysis`) has the link in its prompt, for the person to send.
			const talk = await daemon
				.getAgent(project.id, dock.conversationOf(project.id))
				.catch(() => undefined);
			const silent = talk?.agent.messages.length === 0 && !talk.agent.running;
			return { projectId: project.id, words: silent ? "keep" : "drop" };
		},
	};

	const state = !id
		? remote
			? "이 주소에서는 아직 새 분석을 시작할 수 없습니다."
			: null
		: !current && projects
			? "분석을 찾을 수 없습니다."
			: null;

	return (
		<div className={`mac-card ${s.card}`} data-testid="analysis-card">
			<div className={s.layout} data-open={current !== undefined}>
				<main className={`mac-main ${s.main}`}>
					{state !== null || (id && !current) ? (
						<>
							{view.toolbar(null)}
							{state === null && !listError ? (
								<div className={s.waiting}>
									<SkeletonTalk />
								</div>
							) : (
								<div className={s.state}>
									{listError && !projects ? (
										<>
											<p className="warn" role="alert">
												{listError}
											</p>
											<Button onClick={onReload}>다시 읽기</Button>
										</>
									) : (
										<p role="status" data-testid="analysis-state">
											{state}
										</p>
									)}
								</div>
							)}
						</>
					) : (
						<AiDock
							key={round}
							placement="view"
							view={view}
							slot={SLOT}
							dock={pinned}
							remote={remote}
							inputs={inputs}
							setInputs={setInputs}
							activity={activity}
							onReload={onReload}
							onProject={go}
							onCreated={onReload}
						/>
					)}
				</main>
				<AnalysisRail
					current={current}
					analyses={projects ? analyses : null}
					videos={videos}
					error={listError}
					canStart={!remote}
					onOpen={() => {
						focus.current = true;
					}}
					onOpenProject={onOpenProject}
					onUseTemplate={onUseTemplate}
				/>
			</div>
		</div>
	);
}
