// Why the picked video's card could not make a 새 판 or open a project (#2658), in the screen's words: the daemon's own
// sentences are for the CLI and the agents and name folders.
import { errorMessage, errorSentence } from "@/shared/lib";

/** The one refusal the card asks about instead of saying (a linked CapCut draft is newer). */
export const DRAFT_NEWER = "edition_draft_newer";

const GONE = "프로젝트 폴더를 찾을 수 없습니다. 옮기거나 지웠는지 확인하세요.";
const NOT_OURS = "이 게시물을 올린 Fishcut 프로젝트가 이 컴퓨터에 없습니다.";

const SENTENCES: Readonly<Record<string, string>> = {
	no_post:
		"지표에서 이 게시물을 찾지 못했습니다. 동기화한 뒤 다시 눌러 주세요.",
	post_without_project: NOT_OURS,
	post_project_missing: GONE,
	edition_post_without_project: NOT_OURS,
	edition_source_missing: GONE,
	edition_empty: "타임라인에 조각이 없어 새 판을 만들 수 없습니다.",
	edition_content_in_capcut:
		"이 영상은 CapCut 초안에만 있어 새 판을 만들 수 없습니다. CapCut에서 초안을 복제해 고치세요.",
	edition_of_analysis: "분석 프로젝트로는 새 판을 만들지 않습니다.",
	edition_source_busy:
		"그 프로젝트의 작업이 아직 끝나지 않았습니다. 끝난 뒤 다시 눌러 주세요.",
	edition_in_progress:
		"이 영상의 새 판을 이미 만들고 있습니다. 끝나면 모든 영상에서 확인하세요.",
	edition_source_changed:
		"복사하는 동안 프로젝트의 파일이 바뀌어 만들지 않았습니다. 다시 눌러 주세요.",
	// the words go with the 새 판, so not while the video's conversation is being answered
	pi_agent_busy: "이 영상의 대화에서 응답 중입니다. 끝난 뒤 다시 눌러 주세요.",
};

/** The page's own failures (`shared/api`): the daemon did not answer, and their sentence is the screen's already. */
const UNANSWERED = new Set([
	"daemon_unavailable",
	"request_aborted",
	"bad_response",
]);

/** `failed` is the pressed button's line, for a refusal no table knows: an open can fail in any way an open does. */
export function cardError(error: unknown, failed: string): string {
	const code = (error as { code?: unknown } | null)?.code;
	if (typeof code !== "string") return failed;
	if (UNANSWERED.has(code)) return errorMessage(error);
	return SENTENCES[code] ?? errorSentence(code) ?? failed;
}
