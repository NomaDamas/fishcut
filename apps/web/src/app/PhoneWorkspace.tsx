// The workspace on a phone that opened the Tailscale address (#2520): the home with the prompt, 모든 영상, a video with its
// conversation, 레퍼런스 찾기 and 지표. A computer, a tablet and a narrow window on that address keep the Mac's window
// (App.tsx). What a page types, sends and waits for is kept here, above the pages. The AI 작업실 and the pages that need it are
// there once the daemon says the Mac allowed this device (#2155); until then the lists and the pictures work, and nothing
// is asked that the daemon would refuse.
import {
	type ComponentProps,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import {
	isDone,
	openInDaemon,
	splitAnalyses,
	useProjectList,
} from "@/entities/project";
import { MobileProjectPage, PhoneNewVideo } from "@/pages/editor";
import { PhoneMetrics } from "@/pages/metrics";
import {
	PhoneHome,
	PhoneReferences,
	PhoneTakes,
	PhoneVideos,
	type PhoneWall,
	phoneVideos,
	usePhoneTakes,
} from "@/pages/projects";
import { PhoneSettings } from "@/pages/settings";
import { PhoneWindow } from "@/shared/ui";
import {
	forgetStarted,
	handoffStarted,
	PhoneLocked,
	usePhoneAi,
	useRemoteAiAccess,
	useStartedVideos,
} from "@/widgets/ai-dock";
import { PhoneSidebar } from "@/widgets/workspace-nav";
import { BuildBanner } from "./BuildBanner.tsx";
import {
	goPhone,
	type PhoneRoute,
	parsePhoneHash,
	phoneBack,
	phoneHome,
	usePhoneVisit,
} from "./phone-router.ts";
import { WorkspaceShell } from "./WorkspaceShell.tsx";

/** The sidebar's last conversations. */
const TALKS = 5;

const startScreen = (page: PhoneRoute["page"]) =>
	page === "home" || page === "videos";

/** A video's page with the reference that was just brought into it (#2717). */
function PhoneVideoPage(
	props: Omit<
		ComponentProps<typeof MobileProjectPage>,
		"referenceId" | "onReference"
	>,
) {
	const { referenceOf, refer } = usePhoneTakes();
	const { projectId } = props;
	const onReference = useCallback(
		(id: string | undefined) => refer(projectId, id),
		[refer, projectId],
	);
	return (
		<MobileProjectPage
			{...props}
			referenceId={referenceOf(projectId)}
			onReference={onReference}
		/>
	);
}

export function PhoneWorkspace() {
	const { hash, enter } = usePhoneVisit();
	const route = parsePhoneHash(hash);
	const access = useRemoteAiAccess(true);
	const allowed = access.state === "allowed";
	const ai = usePhoneAi({ allowed, lists: startScreen(route.page) });
	// a video's page follows its own project; the list is read again when the person is back
	const list = useProjectList(route.page !== "video" && route.page !== "new");
	const { read: readList } = list;
	const { overview, talks, talkOf } = ai;
	// a 분석 프로젝트 is not a video (#2542), and a phone has no 영상 분석 yet: neither it nor its conversations are listed
	const { videos: projects, analyses } = useMemo(
		() => splitAnalyses(list.rows ?? []),
		[list.rows],
	);
	const videos = useMemo(
		() => phoneVideos(projects, overview),
		[projects, overview],
	);
	const { setInputs } = ai;
	/** Pi made the project of a begun video: the words that were typed for it go on there. */
	const onMade = useCallback(
		(conversationId: string, projectId: string) => {
			setInputs((now) => handoffStarted(now, conversationId, projectId));
			void readList();
		},
		[setInputs, readList],
	);
	const started = useStartedVideos(
		allowed && startScreen(route.page),
		ai.activity.busy(undefined),
		onMade,
	);
	const [wall, setWall] = useState<PhoneWall>({ find: "", tab: "active" });
	const [sidebar, setSidebar] = useState(false);
	// it belongs to the home: the browser's back or forward under it leaves it behind
	const onHome = route.page === "home";
	useEffect(() => {
		if (!onHome) setSidebar(false);
	}, [onHome]);
	const [name, setName] = useState({ id: "", name: "" });
	const onProjectName = useCallback(
		(id: string, text: string) => setName({ id, name: text }),
		[],
	);
	const title =
		route.page === "video" && name.id === route.projectId
			? name.name
			: "fishcut";
	useEffect(() => {
		document.title = title;
	}, [title]);

	/** A person went into a video: the daemon counts that as an open in the app (#2656). The page does not wait for it. */
	const countOpen = (projectId: string) => {
		const project = list.rows?.find((p) => p.id === projectId);
		if (project) void openInDaemon(list.rows ?? [], project);
	};
	/** Opens a video on the conversation it is worked on in. */
	const openVideo = (projectId: string, conversationId?: string) => {
		const talk = conversationId ?? talkOf(projectId);
		if (typeof talk === "string") talks.open(projectId, talk);
		else if (talk) talks.open(projectId, talk.id ?? "default");
		countOpen(projectId);
		goPhone({ page: "video", projectId });
	};
	const listsOf = (projectId: string) => ({
		rows: list.rows,
		error: list.error,
		card: videos.find((video) => video.ids.includes(projectId))?.project,
		read: readList,
		onDone() {
			setWall({ find: "", tab: "done" });
			goPhone({ page: "videos" });
		},
		onRemoved({ id }: { id: string }) {
			const gone = videos.find((video) => video.project.id === id)?.ids ?? [id];
			ai.forget(gone);
			void readList();
			// the answer may come when the person has gone on to another page
			const now = parsePhoneHash(location.hash);
			if (now.page === "video" && gone.includes(now.projectId)) phoneHome();
		},
	});
	const begun = route.page === "new" ? route.conversationId : undefined;
	const { open } = talks;
	const onCreated = useCallback(
		(projectId: string) => {
			if (begun) {
				forgetStarted(begun);
				onMade(begun, projectId);
			}
			open(projectId, "default");
			goPhone({ page: "video", projectId }, { replace: true });
		},
		[begun, onMade, open],
	);

	const locked = <PhoneLocked access={access} />;
	const page = () => {
		switch (route.page) {
			case "video":
				return (
					<PhoneVideoPage
						key={route.projectId}
						remote
						projectId={route.projectId}
						ai={ai}
						locked={locked}
						enter={enter}
						onBack={phoneBack}
						lists={listsOf(route.projectId)}
						// a version Pi just made: its default conversation, and nothing to say to the daemon that made it
						onVideo={(projectId) => goPhone({ page: "video", projectId })}
						onProjectName={onProjectName}
					/>
				);
			case "new":
				return (
					<PhoneNewVideo
						ai={ai}
						locked={locked}
						conversationId={route.conversationId}
						enter={enter}
						onBack={phoneBack}
						onCreated={onCreated}
					/>
				);
			case "videos":
				return (
					<PhoneVideos
						list={list}
						videos={videos}
						wall={wall}
						onWall={setWall}
						enter={enter}
						onBack={phoneBack}
						onOpen={(project) => openVideo(project.id)}
					/>
				);
			case "references":
				return (
					<PhoneReferences
						allowed={access.state === "checking" ? undefined : allowed}
						projects={projects}
						videos={videos}
						enter={enter}
						onBack={phoneBack}
						onOpen={openVideo}
					/>
				);
			case "metrics":
				return (
					<PhoneMetrics
						locked={!allowed && locked}
						enter={enter}
						onBack={phoneBack}
					/>
				);
			case "home":
				return (
					<PhoneHome
						ai={ai}
						list={list}
						videos={videos}
						started={started}
						startsVideo
						locked={locked}
						errorHint="Mac에서 Fishcut과 Tailscale이 켜져 있는지 확인하세요."
						enter={enter}
						onSidebar={() => setSidebar(true)}
						onVideos={() => goPhone({ page: "videos" })}
						onFind={() => {
							setWall((now) => ({ ...now, focus: true }));
							goPhone({ page: "videos" });
						}}
						onOpen={(project) => openVideo(project.id)}
						onStarted={(conversationId) =>
							goPhone({ page: "new", conversationId })
						}
						// the home's words went there, on the conversation the home already chose (#2726)
						onVideo={(projectId) => {
							countOpen(projectId);
							goPhone({ page: "video", projectId });
						}}
						onNew={(conversationId) => goPhone({ page: "new", conversationId })}
					/>
				);
		}
	};
	return (
		<>
			<WorkspaceShell settings={<PhoneSettings ai={allowed} />}>
				<PhoneWindow>
					<PhoneTakes onOpen={openVideo} onMade={() => void readList()}>
						{page()}
						{sidebar && onHome && (
							<PhoneSidebar
								view="home"
								views={
									allowed
										? ["home", "videos", "references", "metrics"]
										: ["home", "videos", "references"]
								}
								onView={(view) => goPhone({ page: view })}
								videos={
									list.rows && videos.filter((v) => !isDone(v.project)).length
								}
								talks={(overview.conversations ?? [])
									.filter(
										(talk) =>
											talk.title &&
											!analyses.some(({ id }) => id === talk.project_id),
									)
									.slice(0, TALKS)}
								onTalk={openVideo}
								onClose={() => setSidebar(false)}
							/>
						)}
					</PhoneTakes>
				</PhoneWindow>
			</WorkspaceShell>
			<BuildBanner />
		</>
	);
}
