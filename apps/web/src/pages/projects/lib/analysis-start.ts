// What a link starts in 영상 분석 (#2542): the video's 분석 프로젝트, made now or the one it has, and what becomes of the
// words in its conversation. 영상 분석's own prompt and 레퍼런스 찾기's 「영상 분석에서 열기」 (#2660) both start here.
import { DaemonError, daemon, type ProjectSummary } from "@/shared/api";
import type { StartWords } from "@/widgets/ai-dock";
import { readAnalysisLink } from "./analysis-link.ts";

const OLD_DAEMON =
	"이 데몬은 영상 분석을 지원하지 않습니다. 앱을 다시 시작하면 새 데몬이 뜹니다";

export function analysisStart({
	conversationOf,
	onMade,
}: {
	conversationOf(projectId: string): string | undefined;
	/** The project the daemon answered with: the list may not have it yet. */
	onMade(project: ProjectSummary): void;
}): StartWords {
	return async (text) => {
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
		onMade(project);
		if (created || link.words) return { projectId: project.id, words: "send" };
		// The analysis is there already: it is opened and never started a second time. One nobody has talked in yet
		// (`create --analysis`) has the link in its prompt, for the person to send.
		const talk = await daemon
			.getAgent(project.id, conversationOf(project.id))
			.catch(() => undefined);
		const silent = talk?.agent.messages.length === 0 && !talk.agent.running;
		return { projectId: project.id, words: silent ? "keep" : "drop" };
	};
}
