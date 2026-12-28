import { setSkillTemplates } from "@fishcut/core/templates";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	openInDaemon,
	splitAnalyses,
	useProjectList,
} from "@/entities/project";
import { EditorPage, PhonePage } from "@/pages/editor";
import { MetricsPage, type MetricsPick } from "@/pages/metrics";
import {
	AnalysisPage,
	ProjectsPage,
	useProjectStarter,
} from "@/pages/projects";
import { Settings } from "@/pages/settings";
import { daemon, type ProjectSummary } from "@/shared/api";
import { canViewSkills, SKILLS_CHANGED } from "@/shared/api/skills.ts";
import {
	canPickFolder,
	type DashboardView,
	desktopWindows,
	onAssistantRequested,
	onRemoteAddress,
	onThisMac,
	pickFolder,
	useUnsentInput,
} from "@/shared/lib";
import { Button } from "@/shared/ui";
import {
	type AgentWorkspaceInput,
	AiDock,
	AiDockColumn,
	type AiDockController,
	type AiDockProjects,
	AiDockToggle,
	hasDraft,
	METRICS_AI_DOCK_KEY,
	useAgentActivity,
	useAiDock,
	useForgetRemovedProject,
	usePageDock,
	useRemoteDeviceSeen,
	withStartSkill,
} from "@/widgets/ai-dock";
import { type FindActions, WorkspaceWindow } from "@/widgets/workspace-nav";
import { BuildBanner } from "./BuildBanner.tsx";
import { MobileWorkspace } from "./MobileWorkspace.tsx";
import { PhoneWorkspace } from "./PhoneWorkspace.tsx";
import {
	browserDashboard,
	desktopBrowserWorkspace,
	focusBrowserDashboard,
	openBrowserEditor,
	phoneDevice,
} from "./project-windows.ts";
import { go, useRoute } from "./router.ts";
import { useMetricsDock } from "./use-metrics-dock.tsx";
import { WorkspaceShell } from "./WorkspaceShell.tsx";

/**
 * Whether this editor has a dashboard window or tab of its own to go back to (#2166). The desktop app's dashboard window
 * is reopened from the Dock; a tab's opener can be closed while the editor stays, so that is read again when the tab is
 * shown or focused and once a second (a closed opener is a cheap property read).
 */
function useHasDashboard(): boolean {
	const [has, setHas] = useState(() =>
		Boolean(desktopWindows() || browserDashboard()),
	);
	useEffect(() => {
		const read = () => setHas(Boolean(desktopWindows() || browserDashboard()));
		read();
		window.addEventListener("focus", read);
		document.addEventListener("visibilitychange", read);
		const timer = window.setInterval(read, 1000);
		return () => {
			window.removeEventListener("focus", read);
			document.removeEventListener("visibilitychange", read);
			window.clearInterval(timer);
		};
	}, []);
	return has;
}

// The local daemon owns the installed skills. Keep the last good catalog if a
// refresh fails. A newer navigation supersedes any pending response.
function useSkillTemplates() {
	const [, setRevision] = useState<string>();
	useEffect(() => {
		if (!canViewSkills()) return;
		let revision: string | undefined;
		let pending: AbortController | undefined;
		const refresh = async () => {
			if (document.hidden) return;
			pending?.abort();
			pending = new AbortController();
			const { signal } = pending;
			try {
				const { skill_revision, skill_templates } =
					await daemon.skillTemplates(signal);
				if (
					signal.aborted ||
					!skill_templates ||
					skill_revision === undefined ||
					revision === skill_revision
				)
					return;
				setSkillTemplates(skill_templates);
				revision = skill_revision;
				setRevision(revision);
			} catch {
				// Older daemons and offline windows still have the bundled templates.
			}
		};
		void refresh();
		window.addEventListener("focus", refresh);
		window.addEventListener("hashchange", refresh);
		window.addEventListener(SKILLS_CHANGED, refresh);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			pending?.abort();
			window.removeEventListener("focus", refresh);
			window.removeEventListener("hashchange", refresh);
			window.removeEventListener(SKILLS_CHANGED, refresh);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, []);
}

export function App() {
	useSkillTemplates();
	if (location.pathname === "/mobile/") return <MobileWorkspace />;
	if (location.pathname === "/phone/") return <PhonePage />;
	return onRemoteAddress(location) && phoneDevice() ? (
		<PhoneWorkspace />
	) : (
		<WorkspaceApp />
	);
}

function WorkspaceApp() {
	const hasDashboard = useHasDashboard();
	const route = useRoute();
	const [agentInputs, setAgentInputs] = useState(
		new Map<string | undefined, AgentWorkspaceInput>(),
	);
	useUnsentInput(hasDraft(agentInputs));
	// the video picked on 지표 (#2658), which the dock shows; a visit to another view lets go of it
	const [picked, setPicked] = useState<MetricsPick>();
	const onMetrics = route.page === "metrics";
	if (!onMetrics && picked) setPicked(undefined);
	// The AI dock belongs to the start window (홈, 모든 영상, 레퍼런스 찾기), not to one of its views, so its state lives
	// here: `#/assistant/<id>` asks it to open on that project (#1956). 영상 분석 is a conversation itself and has no column.
	const dock = useAiDock(
		route.page === "assistant" ? route.projectId : undefined,
		route.page !== "editor" &&
			route.page !== "metrics" &&
			route.page !== "analysis",
	);
	// 지표 talks in the same conversations and opens the dock on its own (#2658)
	const metricsDock = usePageDock(dock, {
		key: METRICS_AI_DOCK_KEY,
		here: onMetrics,
		held: onMetrics && picked !== undefined,
	});
	const { setProjectId, setOpen } = dock;
	const openMetricsDock = metricsDock.setOpen;
	useEffect(
		() =>
			onAssistantRequested((id) => {
				setProjectId(id);
				if (!onMetrics) return setOpen(true);
				// asked while 지표 is on screen: its own dock shows the project, not a picked video
				setPicked(undefined);
				openMetricsDock(true);
			}),
		[setProjectId, setOpen, onMetrics, openMetricsDock],
	);
	// The home's start (#2091): the hero and the dock share a workspace conversation. When Pi creates a
	// project the dock beside the page opens on it and carries the conversation on.
	const heroFocus = useRef(false);
	const heroDock = useMemo<AiDockController>(
		() => ({
			...dock,
			drawer: false,
			open: true,
			setOpen: () => {},
			projectId: undefined,
			conversationId: undefined,
			adopt: (id: string) => {
				dock.setProjectId(id);
				dock.setOpen(true);
			},
			// only "이 템플릿으로 새 영상" asks for it: the home itself never takes the focus
			takeFocusRequest: () => {
				const asked = heroFocus.current;
				heroFocus.current = false;
				return asked;
			},
		}),
		[dock],
	);
	// the remote address (Tailscale, #2135, #2155): a device of the Mac's tailnet login that the Mac allowed has the AI 작업실
	// about the videos that are already open. This window has no prompt for a new video there: the daemon refuses a project
	// it would make (`projects/open`), and only the phone's home starts the conversation that makes one (#2520)
	const remote = onRemoteAddress(location);
	// the Mac lists a device that opens the address even while the AI 작업실 is shut (#2155)
	useRemoteDeviceSeen(remote);
	// on the home, a dock with no project would be a second prompt for a new video beside the hero: it waits for one
	const homeStart =
		!remote && route.page === "home" && dock.projectId === undefined;
	// the requests the dock has in flight: kept here, so a closed and reopened panel still knows them
	const activity = useAgentActivity();
	// the start window's one list of videos (#2116 follow-up): the sidebar, the 찾기 창, the pages and the dock read it, so
	// it is the same on every view. A project the dock made, or a click of a refresh, reads it again.
	// An editor window has no start window and reads nothing.
	const list = useProjectList(route.page !== "editor");
	// A 분석 프로젝트 is not a video (#2542): every list, count and choice below reads `videos`, only 영상 분석 the rest
	const { videos, analyses } = useMemo(
		() =>
			list.rows
				? splitAnalyses(list.rows)
				: { videos: null, analyses: undefined },
		[list.rows],
	);
	const projectList = useMemo<AiDockProjects>(
		() => ({ rows: videos, error: list.error }),
		[videos, list.error],
	);
	useForgetRemovedProject(dock, videos);
	const { read: readProjects } = list;
	const reloadProjects = useCallback(() => void readProjects(), [readProjects]);
	// 모든 영상's filter and a search the 찾기 창 asked 레퍼런스 찾기 for: kept here, so a visit to another view keeps them
	const [videoFilter, setVideoFilter] = useState("");
	const [referenceSearch, setReferenceSearch] = useState<{
		query: string;
		id: number;
	} | null>(null);
	const openAnalysis = useCallback(
		(projectId: string | undefined) => go({ page: "analysis", projectId }),
		[],
	);
	const chooseProject = useCallback(
		(projectId: string) => {
			// 대화 기록 lists the conversations of an analysis too: they go on in 영상 분석
			if (analyses?.some((item) => item.id === projectId)) {
				openAnalysis(projectId);
				return;
			}
			setProjectId(projectId);
			// an address that names a project follows the dock; the other views keep their address
			if (route.page === "assistant") go({ page: "assistant", projectId });
		},
		[route.page, setProjectId, analyses, openAnalysis],
	);
	// "이 템플릿으로 새 영상": the home's start prompt with the skill in it, ready for the words about the video
	const startWithSkill = useCallback((skill: string) => {
		setAgentInputs((current) => withStartSkill(current, skill));
		heroFocus.current = true;
		go({ page: "home" });
	}, []);
	const [editorName, setEditorName] = useState({ id: "", name: "" });
	const onProjectName = useCallback(
		(id: string, name: string) => setEditorName({ id, name }),
		[],
	);
	const windowTitle =
		route.page === "editor"
			? editorName.id === route.projectId
				? editorName.name
				: "편집기"
			: "fishcut";
	const [windowError, setWindowError] = useState<{
		message: string;
		action: string;
		retry: () => void;
	} | null>(null);
	const windowRequest = useRef(0);
	const openEditor = useCallback(function open(projectId: string) {
		const host = desktopWindows();
		if (!host && !desktopBrowserWorkspace()) {
			go({ page: "editor", projectId });
			return;
		}
		const request = ++windowRequest.current;
		setWindowError(null);
		const failed = () =>
			request === windowRequest.current &&
			setWindowError({
				message: host
					? "편집 창을 열지 못했습니다."
					: "브라우저에서 편집 창을 열지 못했습니다.",
				action: "편집기 열기",
				retry: () => open(projectId),
			});
		if (!host) {
			try {
				if (!openBrowserEditor(projectId)) failed();
			} catch {
				failed();
			}
			return;
		}
		void host.openEditor(projectId).then((ok) => {
			if (!ok) failed();
		}, failed);
	}, []);
	// the window's one way to start a project: the home, 모든 영상's toolbar and the 찾기 창 wait for the same run
	const finishStart = useCallback(
		(projectId: string) => {
			openEditor(projectId);
			reloadProjects();
		},
		[openEditor, reloadProjects],
	);
	const start = useProjectStarter(finishStart);
	// opening a project is an open for the daemon too: its `opened_at` becomes now (the list order and the card's time).
	// The editor does not wait for it, and a folder that moved away only loses the time.
	const { rows } = list;
	const openProject = useCallback(
		(project: ProjectSummary) => {
			const own = () => {
				void openInDaemon(rows ?? [], project).then(reloadProjects);
				openEditor(project.id);
			};
			// a video made in CapCut has an empty document and its card shows its newest version: that is what opens
			// (#2250). Only this computer may follow a link to a draft; one that cannot be read leaves the video itself.
			if (!project.newest_version || !onThisMac(location)) return own();
			void daemon
				.openProjectVersion(project.id, project.newest_version)
				.then((version) => {
					openEditor(version.id);
					reloadProjects();
				}, own);
		},
		[openEditor, reloadProjects, rows],
	);
	// the AI 작업실 menu's 「캔버스와 타임라인」 goes the way the video's card does (#2726), also in a tab of its own, where
	// the item is a link: the daemon hears of the open either way
	const openFromDock = useCallback(
		(projectId: string) => {
			const project = rows?.find((p) => p.id === projectId);
			if (project) openProject(project);
			else openEditor(projectId);
		},
		[rows, openProject, openEditor],
	);
	// a page opens the project it worked on, as 가져가 분석 does with the one it gave the reference to: that very project,
	// not its newest version, and the daemon hears of the open (#2726). One made just now was counted when it was
	// made, whether or not the list has it yet.
	const openWorkedOn = useCallback(
		(projectId: string) => {
			const project = rows?.find((p) => p.id === projectId);
			if (project) void openInDaemon(rows ?? [], project);
			finishStart(projectId);
		},
		[rows, finishStart],
	);
	const dockProps = {
		remote,
		inputs: agentInputs,
		setInputs: setAgentInputs,
		activity,
		projects: projectList,
		onReload: reloadProjects,
		onProject: chooseProject,
		onCreated: reloadProjects,
		analyses: analyses ?? [],
		onAnalysis: openAnalysis,
		onOpenEditor: openFromDock,
	};
	const metrics = useMetricsDock({
		here: onMetrics,
		dock: metricsDock,
		pick: picked,
		setPick: setPicked,
		props: dockProps,
		openWorkedOn,
	});
	// a start from 지표 or 영상 분석 shows its error on 모든 영상, which has the line for it
	const toStartView = () => {
		if (route.page === "metrics" || route.page === "analysis")
			go({ page: "videos" });
	};
	const find: FindActions = {
		onFilterVideos: (query) => {
			setVideoFilter(query);
			go({ page: "videos" });
		},
		// on the remote address this window makes no project and runs no reference search (#2135, #2150)
		...(remote
			? {}
			: {
					onSearchReferences: (query: string) => {
						setReferenceSearch({ query, id: Date.now() });
						go({ page: "references" });
					},
					onNewVideo: () => {
						toStartView();
						void start.create(null);
					},
					...(canPickFolder()
						? {
								onOpenFolder: () => {
									void pickFolder("project").then((folder) => {
										if (!folder) return;
										toStartView();
										void start.open(folder);
									});
								},
							}
						: {}),
				}),
	};
	const showDashboard = useCallback(function show(
		view?: DashboardView,
		projectId?: string,
	) {
		const host = desktopWindows();
		if (!host) {
			const dashboard = browserDashboard();
			if (dashboard) {
				focusBrowserDashboard(dashboard, view, projectId);
				return;
			}
			if ((view === "assistant" || view === "analysis") && projectId)
				go({ page: view, projectId });
			else go({ page: view === "videos" ? "videos" : "home" });
			return;
		}
		const request = ++windowRequest.current;
		setWindowError(null);
		const failed = () =>
			request === windowRequest.current &&
			setWindowError({
				message: "대시보드 창을 열지 못했습니다.",
				action: "다시 열기",
				retry: () => show(view, projectId),
			});
		void host.showDashboard(view, projectId).then((ok) => {
			if (!ok) failed();
		}, failed);
	}, []);
	useEffect(() => {
		document.title = windowTitle;
	}, [windowTitle]);
	return (
		<>
			<WorkspaceShell settings={<Settings />}>
				{route.page === "editor" ? (
					<EditorPage
						key={route.projectId}
						projectId={route.projectId}
						onProjectName={onProjectName}
						onBack={() => showDashboard("videos")}
						onHome={() => showDashboard("home")}
						onAnalysis={(id) => showDashboard("analysis", id)}
						hasDashboard={hasDashboard}
					/>
				) : (
					<WorkspaceWindow
						testId={
							route.page === "metrics"
								? "metrics-page"
								: route.page === "analysis"
									? "analysis-page"
									: "projects-page"
						}
						view={route.page === "assistant" ? "home" : route.page}
						onView={(page) => go({ page })}
						projects={videos}
						onOpenProject={openProject}
						find={find}
					>
						{route.page === "metrics" ? (
							<MetricsPage {...metrics.page} />
						) : route.page === "analysis" ? (
							<AnalysisPage
								id={route.projectId}
								projects={list.rows}
								listError={list.error}
								onReload={reloadProjects}
								onGo={openAnalysis}
								onOpenProject={openProject}
								onUseTemplate={startWithSkill}
								onVideoMade={(projectId) => {
									setProjectId(projectId);
									go({ page: "assistant", projectId });
								}}
								remote={remote}
								dock={dock}
								inputs={agentInputs}
								setInputs={setAgentInputs}
								activity={activity}
							/>
						) : (
							<ProjectsPage
								view={
									route.page === "videos" || route.page === "references"
										? route.page
										: "home"
								}
								projects={videos}
								analyses={analyses}
								listError={list.error}
								read={list.read}
								start={start}
								onOpen={openWorkedOn}
								onOpenProject={openProject}
								filter={videoFilter}
								onFilter={setVideoFilter}
								referenceSearch={referenceSearch}
								onReferenceSearchTaken={() => setReferenceSearch(null)}
								dock={{
									toggle: homeStart ? null : <AiDockToggle dock={dock} />,
									// no start prompt in this window on the remote address (`remote` above)
									...(remote
										? {}
										: {
												hero: (
													<AiDock
														placement="hero"
														dock={heroDock}
														inputs={agentInputs}
														setInputs={setAgentInputs}
														activity={activity}
														projects={projectList}
														onReload={reloadProjects}
														onCreated={reloadProjects}
														onProject={(id) => {
															// a conversation picked from the hero's history goes on in the dock
															chooseProject(id);
															setOpen(true);
														}}
													/>
												),
											}),
									panel: homeStart ? null : (
										<AiDockColumn
											{...dockProps}
											dock={dock}
											note={
												dock.conversationId === undefined
													? metrics.noteOf(dock.projectId)
													: undefined
											}
										/>
									),
								}}
							/>
						)}
					</WorkspaceWindow>
				)}
			</WorkspaceShell>
			{windowError && (
				<div role="alert" className="build-banner">
					<span>{windowError.message}</span>
					<Button onClick={windowError.retry}>{windowError.action}</Button>
					<Button onClick={() => setWindowError(null)}>닫기</Button>
				</div>
			)}
			<BuildBanner />
		</>
	);
}
