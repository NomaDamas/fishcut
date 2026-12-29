// The one table that says a failure in Korean (#1743). The daemon answers a failed request with a stable `code`
// and an English sentence made for the CLI and the agents (`packages/core/protocol`, `ErrorBody`); the screen shows
// the sentence below instead and never the code. `errorMessage` (`error-message.ts`) is the only reader.
//
// Which codes are here: the ones a person meets from a screen and can act on, whose sentence a fixed line says in
// full. A code whose sentence carries a name or a number the person needs (`font_missing`: which fonts,
// `unsupported_media`: which file, `codec_unavailable`: which codec and why) is left to the daemon's own sentence, as
// is every code that only the CLI or an agent can reach. A code the table lacks shows the daemon's sentence as it is.
// The daemon has no list of its codes (each `apiError`, `PublishError`, `DraftSyncError` call names its own), so the
// table is checked against the call sites instead: `apps/web/test/error-sentences.test.ts` fails for a code no
// call site raises.

/** Daemon code -> the sentence the screen shows. */
export const ERROR_SENTENCES = {
	// opening and creating a project
	project_not_found: "이 폴더에 프로젝트가 없습니다.",
	project_not_open: "이 프로젝트는 열려 있지 않습니다.",
	project_exists: "이 위치에는 이미 프로젝트가 있거나 열려 있습니다.",
	project_locked:
		"다른 데몬이 이 프로젝트를 열고 있습니다. 그 데몬을 닫은 뒤 다시 시도하세요.",
	project_id_conflict:
		"같은 문서 id의 프로젝트가 이미 열려 있습니다. 그 프로젝트를 먼저 닫으세요.",
	document_invalid: "프로젝트 문서가 올바르지 않아 열 수 없습니다.",
	pi_agent_busy: "앞의 요청에 아직 응답하고 있습니다. 끝난 뒤 다시 해 주세요.",
	prompt_files_full:
		"이 대화에는 사진과 영상을 더 붙일 수 없습니다. 새 영상으로 시작하세요.",
	path_not_absolute: "절대 경로나 ~/로 시작하는 경로를 적으세요.",

	// 레퍼런스 찾기 (#2660)
	no_reference:
		"붙인 글을 둘러보기에서 찾을 수 없습니다. 검색 결과가 만료됐거나 데이터셋을 지웠을 수 있습니다.",

	// 영상 분석 (#2541, #2542)
	analysis_link_unsupported:
		"지원하지 않는 링크입니다. Instagram 릴스, TikTok, YouTube 영상 링크를 넣으세요.",
	analysis_not_saved:
		"분석 프로젝트를 저장하지 못했습니다. 데이터 폴더의 project-analysis.json 파일을 확인하세요.",
	analysis_busy: "이 레퍼런스를 분석하는 중입니다. 끝난 뒤 다시 시도하세요.",
	template_proposal_replaced:
		"이 구성은 대화의 마지막 제안이 아닙니다. 새 구성을 확인하세요.",
	template_already_made: "이 구성으로 이미 템플릿을 만들었습니다.",
	template_analysis_changed:
		"제안한 뒤 분석 기록이 바뀌었습니다. 대화에서 구성을 다시 제안받으세요.",
	template_name_taken:
		"같은 이름의 스킬이 이미 있습니다. 대화에서 다른 이름으로 다시 제안받으세요.",

	// a CapCut draft project
	draft_missing:
		"연결한 CapCut 초안을 찾을 수 없습니다. 옮기거나 지웠는지 확인하세요.",
	draft_unreadable: "CapCut 초안을 읽을 수 없습니다.",
	draft_link_corrupt:
		"이 프로젝트의 초안 연결 기록(link.json)을 읽을 수 없습니다. 고치거나 지운 뒤 다시 여세요.",
	draft_changed:
		"CapCut에서 이 초안이 바뀌어(저장됨) 방금 편집을 초안에 쓰지 않았고 기록에도 남기지 않았습니다. 초안을 다시 불러오면 지금 초안에서 새 기록으로 이어 갑니다(실행 취소 목록은 비워집니다).",
	draft_busy:
		"다른 Fishcut 프로세스가 이 초안에 쓰는 중입니다. 잠시 뒤 다시 시도하세요.",
	draft_turn_timeout:
		"변경이 너무 오래 걸려 반영하지 않았습니다. 다시 시도하세요.",
	history_busy: "끌기가 열려 있습니다. 끌기를 끝낸 뒤 다시 시도하세요.",

	// 초안 삭제: a finished CapCut draft folder to the Trash (#2084)
	draft_trash_not_published:
		"Fishcut으로 게시한 영상(그 초안이나 그 초안에 이은 프로젝트의 게시 기록이 완료인 영상)의 초안만 삭제할 수 있습니다.",
	draft_trash_done: "이 CapCut 초안은 이미 휴지통으로 옮겼습니다.",
	draft_trash_target_invalid:
		"CapCut의 초안 폴더로 확인되지 않아 옮기지 않았습니다.",
	draft_trash_cloud_synced:
		"CapCut 클라우드에도 있는 초안이라 옮기지 않았습니다. CapCut에서 삭제하세요.",
	draft_trash_capcut_running:
		"CapCut이 켜져 있습니다. CapCut을 종료한 뒤 다시 시도하세요.",
	draft_trash_capcut_unchecked:
		"CapCut이 켜져 있는지 확인하지 못했습니다. CapCut을 종료한 뒤 다시 시도하세요.",
	draft_trash_open:
		"다른 프로그램이 이 초안을 열고 있어 옮기지 않았습니다. 닫은 뒤 다시 시도하세요.",
	draft_trash_unchecked:
		"초안이 열려 있는지 확인하지 못해 옮기지 않았습니다. 잠시 뒤 다시 시도하세요.",
	draft_trash_failed: "초안을 휴지통으로 옮기지 못했습니다.",
	draft_trash_unrecorded:
		"초안은 휴지통으로 옮겼지만 삭제했다는 기록을 쓰지 못했습니다.",
	draft_trash_local_only: "CapCut 초안은 이 컴퓨터에서만 삭제할 수 있습니다.",

	// export and the project bundle
	empty_document: "조각이 없는 문서라 내보낼 수 없습니다.",
	folder_not_granted:
		"고른 저장 위치를 쓸 수 없습니다. 저장 위치를 다시 고르세요.",
	folder_unusable:
		"저장 위치가 쓸 수 있는 폴더가 아닙니다. 있는 폴더를 고르세요.",
	bundle_corrupt: "프로젝트 묶음이 손상되었습니다.",
	bundle_invalid: "프로젝트 묶음의 내용이 올바르지 않습니다.",

	// what a job needs from the timeline
	nothing_to_hear: "타임라인에 소리가 있는 영상이나 오디오 조각이 없습니다.",
	nothing_to_translate: "이 트랙에 번역할 글이 없습니다.",
	no_script: "대본에 줄이 없습니다.",
	words_not_timed:
		"단어 시각이 없는 대본 줄이 있습니다. 나레이션을 만들고 단어 시각을 맞춘 뒤 다시 시도하세요.",
	not_recorded: "고른 조각이 녹화한 영상이나 오디오 파일이 아닙니다.",
	not_video: "고른 조각이 영상이 아닙니다.",
	media_unavailable: "이 에셋의 파일을 찾을 수 없습니다.",
	no_audio: "이 레퍼런스에는 소리가 없습니다.",

	// 목소리 프리셋 and a channel's 기본 목소리 (#2290)
	voice_preset_missing:
		"채널에 정해 둔 목소리가 이 컴퓨터에 없습니다. 채널의 기본 목소리를 다시 고르세요.",
	voice_preset_in_use:
		"게시 채널이 기본 목소리로 쓰는 프리셋이라 지울 수 없습니다. 그 채널의 기본 목소리를 먼저 바꾸세요.",
	sample_timeout:
		"소리를 만드는 데 너무 오래 걸려 멈췄습니다. 다시 시도하세요.",

	// keys (the key's own name is never shown, #1735)
	key_missing: "API 키가 없습니다. 설정의 API 키에서 넣으세요.",
	// a locked keychain, or a daemon that kept running across a logout (#2900): the app has no button that restarts it
	keychain_unavailable:
		"macOS 키체인을 읽지 못했습니다. 키체인이 잠겼으면 잠금을 푸세요. 로그아웃했다가 다시 로그인한 뒤라면 Mac을 재시동하세요.",

	// 레퍼런스 찾기 and the media search
	discovery_key_missing:
		"API 키가 없습니다. 설정의 API 키에서 넣거나 공개 영상 링크를 가져오세요.",
	discovery_unavailable:
		"이 검색 서비스를 지금 쓸 수 없습니다. 공개 영상 링크를 가져오세요.",
	discovery_unsupported:
		"이 플랫폼의 검색은 지원하지 않습니다. 공개 영상 링크를 가져오세요.",
	discovery_busy: "같은 작업이 이미 진행 중입니다. 끝난 뒤 다시 시도하세요.",
	search_again: "최근 검색 결과에 없는 항목입니다. 다시 검색하세요.",

	// publishing
	publishing_failed: "게시 중 예기치 않은 오류가 생겼습니다. 다시 시도하세요.",
	not_connected: "게시 채널이 연결돼 있지 않습니다. 다시 연결하세요.",
	approval_mismatch: "승인한 검토와 지금 내용이 다릅니다. 검토를 다시 하세요.",
	already_scheduled:
		"같은 게시가 이미 예약돼 있습니다. 예약을 취소한 뒤 시각을 바꾸세요.",
	account_restricted:
		"Instagram 계정이 Meta에 의해 제한돼 있어 올릴 수 없습니다. Instagram 앱에서 로그인해 요구하는 조치를 마친 뒤 다시 시도하세요.",
	duplicate:
		"이 영상은 이미 이 채널에 보냈거나 보냈을 수 있습니다. 게시 기록을 확인하세요.",
	no_file: "게시할 영상 파일이 없습니다. 먼저 내보내세요.",

	// any request
	internal:
		"데몬이 요청을 끝내지 못했습니다. daemon.log를 확인한 뒤 다시 시도하세요.",
	launch_invalid:
		"이 창의 주소가 실행 중인 데몬의 것이 아닙니다. 데몬이 다시 시작됐다면 앱을 다시 여세요.",
} as const;

/**
 * Failures the page makes itself (no daemon answer carries them), under the same rule: one sentence per name. The
 * browser's own sentence for a refused microphone is English and says nothing about what to do.
 */
export const CLIENT_FAILURE_SENTENCES = {
	model_download_failed: "모델을 받지 못했습니다.",
	microphone_denied:
		"마이크 사용이 거절되었습니다. 브라우저 설정에서 권한을 허용하세요.",
	microphone_failed: "마이크를 열지 못했습니다.",
	microphone_unsupported: "이 브라우저에서는 마이크 녹음을 사용할 수 없습니다.",
} as const;

/** Where no analysis can be started: the daemon makes no 분석 프로젝트 for the remote address (#2541). */
export const ANALYSIS_NOT_HERE =
	"이 주소에서는 아직 새 분석을 시작할 수 없습니다.";

/** The sentence for a daemon code or a page-made failure name, or undefined when the table has none. */
export function errorSentence(code: string): string | undefined {
	const tables: readonly { readonly [code: string]: string }[] = [
		ERROR_SENTENCES,
		CLIENT_FAILURE_SENTENCES,
	];
	for (const table of tables)
		if (Object.hasOwn(table, code)) return table[code];
	return undefined;
}
