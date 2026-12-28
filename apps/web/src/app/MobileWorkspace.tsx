// The workspace on a phone that was paired with a QR code (#2091, #2520): its own port on the Mac answers the list, a video
// and that video's conversation, and nothing else. So it has the home, 모든 영상 and a video's page, without a new video, a
// sidebar and what Pi does over all videos.
import { useCallback, useEffect, useMemo, useState } from "react";
import { type ProjectList, splitAnalyses } from "@/entities/project";
import { ConnectPhone, MobileProjectPage } from "@/pages/editor";
import {
	PhoneHome,
	PhoneVideos,
	type PhoneWall,
	phoneVideos,
} from "@/pages/projects";
import { DaemonError, daemon, type ProjectSummary } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { Button, LoaderIcon, type PhoneEnter, PhoneWindow } from "@/shared/ui";
import { PhoneAiOff, usePhoneAi } from "@/widgets/ai-dock";
import { goPhone, phoneBack, usePhoneVisit } from "./phone-router.ts";

export function mobileRoute(hash: string) {
	if (hash === "" || hash === "#/") return { page: "home" } as const;
	if (hash === "#/videos") return { page: "videos" } as const;
	const ticket = /^#\/pair\/([a-f0-9]{64})$/.exec(hash)?.[1];
	if (ticket) return { page: "pair", ticket } as const;
	const encoded = /^#\/p\/([^/]+)$/.exec(hash)?.[1];
	if (encoded) {
		try {
			const projectId = decodeURIComponent(encoded);
			if (projectId.trim() && ![".", ".."].includes(projectId))
				return { page: "editor", projectId } as const;
		} catch {
			/* A truncated encoded project ID cannot address a project. */
		}
	}
	return { page: "invalid" } as const;
}

function WorkspaceInvitation({ ticket }: { ticket: string }) {
	const [phase, setPhase] = useState<"checking" | "connect" | "error">(
		"checking",
	);
	const [failure, setFailure] = useState("");
	useEffect(() => {
		const restored = (event: PageTransitionEvent) => {
			if (event.persisted) setPhase("checking");
		};
		window.addEventListener("pageshow", restored);
		return () => window.removeEventListener("pageshow", restored);
	}, []);
	useEffect(() => {
		if (phase !== "checking") return;
		const controller = new AbortController();
		const check = async () => {
			try {
				await daemon.listProjects({
					signal: controller.signal,
					cache: "no-store",
					redirect: "error",
				});
				if (!controller.signal.aborted && location.hash === `#/pair/${ticket}`)
					location.replace("/mobile/#/");
			} catch (error) {
				if (controller.signal.aborted) return;
				if (
					error instanceof DaemonError &&
					(error.status === 401 || error.status === 403)
				)
					setPhase("connect");
				else {
					setFailure(errorMessage(error));
					setPhase("error");
				}
			}
		};
		void check();
		return () => controller.abort();
	}, [ticket, phase]);
	if (phase === "connect")
		return (
			<ConnectPhone
				onConnect={async (name) => {
					try {
						await daemon.redeemWorkspacePhone(ticket, name);
					} catch (error) {
						if (!(error instanceof DaemonError) || !error.retryable)
							throw error;
						setFailure(errorMessage(error));
						setPhase("error");
						return;
					}
					if (location.hash === `#/pair/${ticket}`)
						location.replace("/mobile/#/");
				}}
			/>
		);
	return (
		<main>
			{phase === "checking" ? (
				<p role="status">
					<LoaderIcon spinning inline /> 휴대폰 연결을 확인하는 중입니다.
				</p>
			) : (
				<>
					<p role="alert">{failure}</p>
					<Button onClick={() => setPhase("checking")}>다시 시도</Button>
				</>
			)}
		</main>
	);
}

const POLL_MS = 5000;
const NONE: readonly never[] = [];

/**
 * The list a paired phone reads. Its port has no stream of changes, so it is read every few seconds while a list is on
 * the screen. The answer also says whether the Mac lets this phone use the AI 작업실. A phone the Mac does not know any
 * more stops asking and keeps no names.
 */
function usePairedList(enabled: boolean): ProjectList & { ai: boolean } {
	const [rows, setRows] = useState<ProjectSummary[] | null>(null);
	const [ai, setAi] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const read = useCallback(async () => setAttempt((n) => n + 1), []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` reads the list again when the person asks
	useEffect(() => {
		if (!enabled) return;
		let active = true;
		let reading = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const ask = async () => {
			if (reading) return;
			clearTimeout(timer);
			reading = true;
			try {
				const answer = await daemon.workspaceProjects({ cache: "no-store" });
				if (active) {
					setRows(answer.projects);
					setAi(answer.ai_enabled === true);
					setError(null);
				}
			} catch (e) {
				if (active) setError(errorMessage(e));
				if (e instanceof DaemonError && [401, 403].includes(e.status)) {
					if (active) {
						setRows(null);
						setAi(false);
					}
					return;
				}
			} finally {
				reading = false;
			}
			if (active && !document.hidden) timer = setTimeout(ask, POLL_MS);
		};
		const shown = () => {
			if (!document.hidden) void ask();
		};
		void ask();
		document.addEventListener("visibilitychange", shown);
		return () => {
			active = false;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", shown);
		};
	}, [enabled, attempt]);
	return useMemo(() => ({ rows, ai, error, read }), [rows, ai, error, read]);
}

export function MobileWorkspace() {
	const { hash, enter } = usePhoneVisit();
	const route = mobileRoute(hash);
	switch (route.page) {
		case "pair":
			return <WorkspaceInvitation key={route.ticket} ticket={route.ticket} />;
		case "invalid":
			return (
				<main>
					<p>
						휴대폰 연결 주소가 올바르지 않습니다. Mac에서 새 QR 코드를
						스캔하세요.
					</p>
					<Button onClick={() => goPhone({ page: "home" }, { replace: true })}>
						홈으로
					</Button>
				</main>
			);
		default:
			return <PairedPhone route={route} enter={enter} />;
	}
}

function PairedPhone({
	route,
	enter,
}: {
	route: Extract<
		ReturnType<typeof mobileRoute>,
		{ page: "home" | "videos" | "editor" }
	>;
	enter: PhoneEnter;
}) {
	const list = usePairedList(route.page !== "editor");
	const ai = usePhoneAi({ allowed: list.ai, lists: false });
	const { overview } = ai;
	// a 분석 프로젝트 is not a video (#2542)
	const videos = useMemo(
		() => phoneVideos(splitAnalyses(list.rows ?? []).videos, overview),
		[list.rows, overview],
	);
	const [wall, setWall] = useState<PhoneWall>({ find: "", tab: "active" });
	const onVideo = (projectId: string) => goPhone({ page: "video", projectId });
	const onOpen = (project: ProjectSummary) => onVideo(project.id);
	const errorHint =
		"Mac의 설정에서 휴대폰 연결을 확인하고 QR 코드를 다시 스캔하세요.";
	return (
		<PhoneWindow>
			{route.page === "editor" ? (
				<MobileProjectPage
					key={route.projectId}
					projectId={route.projectId}
					ai={ai}
					locked={<PhoneAiOff />}
					enter={enter}
					onBack={phoneBack}
				/>
			) : route.page === "videos" ? (
				<PhoneVideos
					list={list}
					videos={videos}
					wall={wall}
					onWall={setWall}
					errorHint={errorHint}
					enter={enter}
					onBack={phoneBack}
					onOpen={onOpen}
				/>
			) : (
				<PhoneHome
					ai={ai}
					list={list}
					videos={videos}
					started={NONE}
					startsVideo={false}
					locked={list.rows && <PhoneAiOff />}
					errorHint={errorHint}
					enter={enter}
					onVideos={() => goPhone({ page: "videos" })}
					onFind={() => {
						setWall((now) => ({ ...now, focus: true }));
						goPhone({ page: "videos" });
					}}
					onOpen={onOpen}
					onVideo={onVideo}
				/>
			)}
		</PhoneWindow>
	);
}
