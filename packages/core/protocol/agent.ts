import type {
	PiPermissionMode,
	PiPermissionRequest,
} from "./agent-permission.ts";
import type { PiStageApproval } from "./agent-stage.ts";
import type { PiLookedCut, PiTemplateProposal } from "./agent-template.ts";

export * from "./agent-permission.ts";
export * from "./agent-stage.ts";

export const PI_AGENT_MAX_PROMPT_LENGTH = 16_000;
export const PI_AGENT_MAX_MODEL_LENGTH = 256;
/** The separate OpenAI API profile that can coexist with ChatGPT subscription login. */
export const OPENAI_API_PROVIDER_ID = "openai-api";
export const OPENAI_API_BASE_URL = "https://api.openai.com/v1";
/** The most photos and videos that may wait for the project of one new video (#2718). */
export const PI_REQUEST_FILES_MAX = 10;

/** A photo or video that goes with a request, by the asset it is, or will be once there is a project. */
export interface PiRequestFile {
	readonly name: string;
	readonly asset_id: string;
}

/**
 * The request as Pi reads it: the words, then a line for each file. A name is the person's own file's; a line break in
 * it would end the line.
 */
export const withRequestFiles = (
	text: string,
	files: readonly PiRequestFile[],
): string =>
	[
		text,
		...files.map(
			({ name, asset_id }) =>
				`첨부: ${name.replace(/\s+/g, " ").trim()} (에셋 ID: ${asset_id})`,
		),
	]
		.filter(Boolean)
		.join("\n");

/**
 * The request with a line for the reference it is about (#2717), by its asset alone. Its title is a stranger's words, a
 * whole caption on some platforms: Pi reads that in the project, as data, and never here among the person's own words.
 */
export const withRequestReference = (text: string, asset_id: string): string =>
	`${text}\n레퍼런스 (에셋 ID: ${asset_id})`;

const ASSET_LINE = /^(?:첨부: (.+)|레퍼런스) \(에셋 ID: ([\w-]+)\)$/;

/** The words of a request, the files its lines name, and the reference asset it is about. */
export function splitRequest(text: string): {
	text: string;
	files: PiRequestFile[];
	reference?: string;
} {
	const files: PiRequestFile[] = [];
	let reference: string | undefined;
	const words = text.split("\n").filter((line) => {
		const [, name, asset_id] = ASSET_LINE.exec(line) ?? [];
		if (!asset_id) return true;
		if (name) files.push({ name, asset_id });
		else reference = asset_id;
		return false;
	});
	return {
		text: files.length || reference ? words.join("\n").trim() : text,
		files,
		...(reference ? { reference } : {}),
	};
}

export const PI_THINKING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];
export const isPiThinkingLevel = (value: unknown): value is PiThinkingLevel =>
	typeof value === "string" &&
	(PI_THINKING_LEVELS as readonly string[]).includes(value);

export const PI_AGENT_STEER_MODES = ["steer", "follow_up"] as const;
export type PiAgentSteerMode = (typeof PI_AGENT_STEER_MODES)[number];
export const isPiAgentSteerMode = (value: unknown): value is PiAgentSteerMode =>
	typeof value === "string" &&
	(PI_AGENT_STEER_MODES as readonly string[]).includes(value);

/** Fishcut tools that may be shown in the public agent activity list. */
export const PI_AGENT_ACTION_LABELS = {
	project_create: "프로젝트 만들기",
	project_inspect: "프로젝트 확인",
	media_search: "프로젝트 에셋 검색",
	timeline_inspect: "타임라인 확인",
	timeline_plan: "편집 계획 확인",
	command_propose: "편집 제안",
	command_apply: "편집 적용",
	undo: "실행 취소",
	fishcut_guide: "제작 안내 읽기",
	fishcut_cli: "Fishcut CLI 실행",
	reference_look: "레퍼런스 그림 보기",
	reference_questions: "레퍼런스 질문 읽기",
	reference_answer: "레퍼런스 질문에 답하기",
	subagent_review: "독립 검토 실행",
	template_propose: "구성 제안",
	subagent_run: "하위 에이전트 실행",
	bash: "명령 실행",
	read: "파일 읽기",
	write: "파일 쓰기",
	edit: "파일 수정",
	grep: "내용 검색",
	find: "파일 찾기",
	ls: "폴더 보기",
	bash_background: "백그라운드 명령 시작",
	bash_status: "백그라운드 명령 확인",
	bash_stop: "백그라운드 명령 중지",
} as const;

/** Only these operations can leave the daemon for the activity list. */
export const PI_CLI_ACTIVITY_LABELS = {
	giphy_search: "GIPHY 검색",
	giphy_import: "GIPHY 가져오기",
	external_search: "외부 영상 검색",
	visual_search: "사진과 영상 검색",
	audio_search: "소리 검색",
	asset_import: "에셋 가져오기",
	reference_import: "레퍼런스 가져오기",
	reference_analysis: "레퍼런스 분석",
	stage_check: "제작 단계 확인",
	stage_update: "제작 단계 기록",
	stage_approve: "승인 요청",
	edit: "편집 적용",
	edit_preview: "편집 미리 보기",
	style_check: "대본 스타일 확인",
	speech: "나레이션 만들기",
	speech_align: "나레이션 시각 맞추기",
	subtitles: "자막 만들기",
	frames: "프레임 뽑기",
	render: "영상 내보내기",
	publish_review: "게시 검토",
	publish: "게시",
	publish_report: "지표 읽기",
	publish_videos: "게시물 잇기와 떼기",
	video_channel: "올릴 채널 정하기",
	reference_shelf: "레퍼런스 보관함 읽기",
	reference_browse: "둘러보기 읽기",
	language_version: "언어판 만들기",
	edition: "새 판 만들기",
} as const;
export type PiCliActivity = keyof typeof PI_CLI_ACTIVITY_LABELS;

const COMMAND_ACTIVITY: Readonly<Record<string, PiCliActivity>> = {
	"audio-search": "audio_search",
	"visual-search": "visual_search",
	apply: "edit",
	export: "render",
	frames: "frames",
	create: "language_version",
};

const SUBCOMMAND_ACTIVITY: Readonly<Record<string, PiCliActivity>> = {
	"guides add": "edit",
	"guides set": "edit",
	"guides delete": "edit",
	"guides clear": "edit",
	"guides grid": "edit",
	"giphy search": "giphy_search",
	"giphy import": "giphy_import",
	"discover search": "external_search",
	"discover import": "reference_import",
	"discover attach": "reference_import",
	"discover shelf": "reference_shelf",
	"discover browse": "reference_browse",
	"discover words": "reference_browse",
	"discover post": "reference_browse",
	"reference add": "reference_import",
	"reference download": "reference_import",
	"reference analyze": "reference_analysis",
	"reference survey": "reference_analysis",
	"reference moments": "reference_analysis",
	"reference tiles": "reference_analysis",
	"reference review-prepare": "reference_analysis",
	"reference review-apply": "reference_analysis",
	"fonts import": "asset_import",
	"stage status": "stage_check",
	"stage check": "stage_check",
	"stage start": "stage_update",
	"stage done": "stage_update",
	"stage approve": "stage_approve",
	"style check": "style_check",
	"speech synthesize": "speech",
	"speech align": "speech_align",
	"captions translate": "subtitles",
	"captions add-translation": "subtitles",
	"job visual_search.fetch": "asset_import",
	"job audio_search.fetch": "asset_import",
	"job frame.default_sound": "asset_import",
	"job speech.synthesize": "speech",
	"job speech.align": "speech_align",
	"job captions.generate": "subtitles",
	"job captions.translate": "subtitles",
	"job frames.render": "frames",
	"job export.render": "render",
	"publish review": "publish_review",
	"publish upload": "publish",
	"publish report": "publish_report",
	"publish join": "publish_videos",
	"publish apart": "publish_videos",
	"publish regroup": "publish_videos",
	"publish channel": "video_channel",
};

/** The production CLI tool's original argv, before it binds a project or adds flags. */
export function piCliActivity(argv: unknown): PiCliActivity | undefined {
	if (!Array.isArray(argv) || !argv.every((part) => typeof part === "string"))
		return undefined;
	const [command, subcommand] = argv;
	if (command === undefined) return undefined;
	const key = `${command} ${subcommand}`;
	if (Object.hasOwn(SUBCOMMAND_ACTIVITY, key)) return SUBCOMMAND_ACTIVITY[key];
	if (command === "apply" && argv.includes("--dry-run")) return "edit_preview";
	// `create` makes a 언어판 with --lang and a 새 판 with --edition (#2725)
	if (command === "create" && argv.includes("--edition")) return "edition";
	if (
		(command === "audio-search" || command === "visual-search") &&
		(!subcommand || subcommand === "sources" || subcommand.startsWith("-"))
	)
		return undefined;
	return Object.hasOwn(COMMAND_ACTIVITY, command)
		? COMMAND_ACTIVITY[command]
		: undefined;
}

/** Available model labels and the current selection, without any connection details. */
export interface PiAgentCatalog {
	/** Fishcut's saved preference, including an ID no longer offered. Older daemons omit it. */
	default_model?: string | null;
	models: { id: string; label: string }[];
	/** The providers of `models`, by the part of a model's ID before the first `/`. */
	providers?: Record<string, PiCatalogProvider>;
	model: string | null;
	/** Fishcut's saved workspace thinking/effort preference; null follows Pi settings. */
	default_thinking_level?: PiThinkingLevel | null;
	/** Effective thinking/effort level for the selected model. */
	thinking_level?: PiThinkingLevel | null;
	/** Thinking/effort levels supported by the selected model. */
	available_thinking_levels?: PiThinkingLevel[];
	/** 권한 모드 a new conversation starts in. Told only to callers on this computer, who can set it. */
	default_permission_mode?: PiPermissionMode;
	/** Pi is signed in to a Claude account, whose models are not among `models`, and Claude Code is not connected instead. */
	claude_sign_in_not_used?: true;
}

/**
 * The provider ID of this computer's Claude Code (#2826): its models are `claude-code/<name>`. Claude Code answers a
 * conversation with such a model itself, in place of Pi, so only this computer can use one.
 */
export const CLAUDE_CODE = "claude-code";
export const isClaudeCodeModel = (id: string | null | undefined): boolean =>
	id?.startsWith(`${CLAUDE_CODE}/`) === true;
/** Who answers or works, by the `by` of a message, a turn or an activity. */
export const agentName = (by: string | undefined): "Claude" | "Pi" =>
	by === CLAUDE_CODE ? "Claude" : "Pi";
/** Said where a person looks for the Claude that Pi is signed in to: the settings, a terminal, a refused request. */
export const PI_CLAUDE_NOT_USED =
	"Pi의 Claude 로그인은 쓰지 않습니다. Anthropic이 다른 앱에 허용하지 않습니다.";

/** What stands between the AI 작업실 and this computer's Claude Code, the first thing first; `ready` for nothing. */
export const CLAUDE_CODE_STATES = [
	"missing",
	"old",
	"signed_out",
	"ready",
] as const;
/** The Claude Code installed on this computer as Fishcut finds it. Never an address, an organization or a token. */
export interface ClaudeCodeStatus {
	state: (typeof CLAUDE_CODE_STATES)[number];
	/** The installed version, once there is one. */
	version?: string;
	/** The oldest version Fishcut starts. */
	needs: string;
	/** What it is signed in with, only while `ready`: the plan's or the cloud provider's name, in words for a person. */
	account?: { kind: "subscription" | "api_key" | "cloud"; name: string };
	/** The person connected it to the AI 작업실. */
	connected: boolean;
	/**
	 * Connecting it also makes this model the default one, because the default there is cannot be used. `pi_sign_in`: that
	 * one belongs to Pi's own Claude sign-in.
	 */
	becomes_default?: { model: string; instead_of: "none" | "pi_sign_in" };
}

/** What a model picker says about a provider. */
export interface PiCatalogProvider {
	name: string;
	/** Its calls count against the person's ChatGPT plan. OpenAI asks an app to say so where the model is picked. */
	chatgpt_plan?: true;
}

/** A provider visible in Fishcut's local Pi connection settings. Secrets are never included. */
export interface PiAgentProvider {
	id: string;
	name: string;
	base_url?: string;
	configured: boolean;
	auth_source?: string;
	/** Pi ships this provider; false for a server the person added. */
	built_in: boolean;
	/** What the credential in use is. Absent while the provider is not configured. */
	auth_kind?: "subscription" | "account" | "api_key";
	/**
	 * How Fishcut can connect it: an account sign-in it starts itself, one API key the person types, or the Claude Code of
	 * this computer, which has its own sign-in.
	 */
	connect: ("sign_in" | "api_key" | "claude_code")[];
	/** Only of `CLAUDE_CODE`. */
	claude_code?: ClaudeCodeStatus;
	/**
	 * A sign-in Pi has and Fishcut never uses, so its models are not offered: Anthropic lets no other app use a Claude
	 * account (#2826).
	 */
	not_used?: true;
	/**
	 * What the person's models.json changes about a provider Pi ships: "address" when its requests, or those of one of its
	 * models, go to another address than Pi's, else "settings" for anything else. Absent when there is nothing.
	 */
	customized?: "address" | "settings";
	/** The ones the credential in use can call; every one Pi knows while the provider is not configured. */
	models: {
		id: string;
		label: string;
		api: string;
		reasoning: boolean;
		prompt_cache?: { short?: number; long?: number };
	}[];
}

/** An account sign-in the daemon runs for one provider. The daemon keeps the last one, also after it ended. */
export interface PiAgentSignIn {
	/** One attempt. */
	id: string;
	provider: string;
	status: "waiting" | "connected" | "failed" | "canceled";
	/** The address to open; only on the Unix socket, only while waiting. */
	url?: string;
	/** The code the service gave with the address, to type there or to compare; where and when `url` is. */
	user_code?: string;
	/** While waiting: the person types the code, because the address does not hold it. */
	needs_code?: true;
	/** While waiting: a window asked for it, and the daemon opened it in the default browser. */
	opened?: true;
	/** Why it failed. */
	error?: { code: string; message: string };
	expires_at: string;
}

/** Public progress of a Fishcut tool invocation. CLI arguments and output stay out of this record. */
export interface PiAgentAction {
	id: string;
	tool: string;
	operation?: PiCliActivity;
	status: "running" | "done" | "failed";
}

/** Older activity records may lack an operation, and unknown labels are never displayed verbatim. */
export function piAgentActionLabel({
	tool,
	operation,
}: Pick<PiAgentAction, "tool" | "operation">): string {
	if (
		tool === "fishcut_cli" &&
		operation !== undefined &&
		Object.hasOwn(PI_CLI_ACTIVITY_LABELS, operation)
	)
		return PI_CLI_ACTIVITY_LABELS[operation];
	return Object.hasOwn(PI_AGENT_ACTION_LABELS, tool)
		? PI_AGENT_ACTION_LABELS[tool as keyof typeof PI_AGENT_ACTION_LABELS]
		: "프로젝트 작업";
}

/** The daemon's supported paid production operations, shown before the person decides. */
export const PI_PRODUCTION_OPERATION_LABELS = {
	"image.generate": "이미지 만들기",
	"video.generate": "영상 만들기",
	"audio.generate": "오디오 만들기",
	"music.generate": "음악 만들기",
	"sound_effect.generate": "효과음 만들기",
	"speech.generate": "음성 만들기",
	"speech.synthesize": "나레이션 만들기",
	"speech.sample": "목소리 시험 듣기",
} as const;
export type PiProductionOperation = keyof typeof PI_PRODUCTION_OPERATION_LABELS;

export interface PiProductionApproval {
	id: string;
	model: string;
	operation: PiProductionOperation;
	provider?: string;
	estimated_usd?: number;
	max_cost_usd?: number;
}

/**
 * What waits for a person: a paid job (no `kind`), the script or the draft (`agent-stage.ts`), or a tool call the
 * permission mode asks about.
 */
export type PiPendingApproval =
	| PiProductionApproval
	| PiStageApproval
	| PiPermissionRequest;

export const isPaidApproval = (
	approval: PiPendingApproval,
): approval is PiProductionApproval => !("kind" in approval);
export const isStageApproval = (
	approval: PiPendingApproval,
): approval is PiStageApproval =>
	"kind" in approval &&
	(approval.kind === "script" || approval.kind === "draft");

export interface PiConversationSummary {
	id: string;
	project_id: string;
	title: string;
	updated_at: string;
	/** The newest words of the conversation, on one line; absent while nobody has said anything. */
	last_message?: { role: "user" | "assistant"; text: string };
}

/**
 * What Pi does right now in one open project (`GET /api/agent/activity`, #2520). A project that is not in the list has
 * no turn running, so it has no approval waiting either.
 */
export interface PiProjectActivity {
	project_id: string;
	conversation_id: string;
	/** Who works, when it is not Pi. */
	by?: typeof CLAUDE_CODE;
	/** The newest thing the turn did or does; absent until its first tool runs. */
	action?: PiAgentAction;
	pending_approval?: PiProductionApproval;
}

export interface PiAgentUsageTotals {
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
	total_tokens: number;
	cost_usd: number;
}

export interface PiAgentModelUsage extends PiAgentUsageTotals {
	provider: string;
	model: string;
}

export interface PiAgentUsageSummary {
	totals: PiAgentUsageTotals;
	by_model: PiAgentModelUsage[];
}

/** A language version (`create --lang`) as it was made: its name may have changed since. */
export interface PiLanguageVersion {
	project_id: string;
	name: string;
	language: string;
}

/** The daemon's project-scoped Pi conversation, shared by the editor and CLI. */
export interface PiAgentState extends PiAgentCatalog {
	/** Omitted by daemons that only support one journal per project. */
	conversation_id?: string;
	project_running?: boolean;
	created_project_id?: string;
	/** A project override; null follows the Fishcut workspace default. */
	project_model?: string | null;
	/** Available workspace default before this project's override. */
	effective_default_model?: string | null;
	/** A conversation thinking/effort override; null follows workspace default. */
	project_thinking_level?: PiThinkingLevel | null;
	/** Effective workspace default thinking/effort before conversation override. */
	effective_default_thinking_level?: PiThinkingLevel | null;
	messages: {
		role: "user" | "assistant";
		text: string;
		/** Who gave this answer, when it was not Pi. */
		by?: typeof CLAUDE_CODE;
		/** Successful local skill reads for this user request, including its continuation. */
		skills_read?: string[];
		/** The 컷 whose pictures the agent was given after this message; only in an 분석 프로젝트 (#2542). */
		cuts?: readonly PiLookedCut[];
		/** How many tool runs this user request took so far, also the ones `actions` no longer lists; absent for none. */
		steps?: number;
		/** The language versions this user request made. Each is a project of its own; the conversation stays where it is. */
		language_versions?: PiLanguageVersion[];
	}[];
	/** Provider-reported usage from completed messages, when the session has usage records. */
	usage?: PiAgentUsageSummary;
	running: boolean;
	/** Who works on the running turn, when it is not Pi. */
	by?: typeof CLAUDE_CODE;
	error: string | null;
	actions?: PiAgentAction[];
	/**
	 * The one request a person answers now. A paid job takes `{id, approved}`. The approval of the script or the draft
	 * takes `{id, stage_approved}` and a permission request `{id, decision}`; both are told to callers on this computer
	 * only.
	 */
	pending_approval?: PiPendingApproval;
	/** How many more permission requests wait behind `pending_approval`; absent for none. */
	approvals_waiting?: number;
	/** 권한 모드 of this conversation; only on this computer, where it can be set. */
	permission_mode?: PiPermissionMode;
	/** Only in the conversation of an 분석 프로젝트 (#2542). */
	template_proposal?: PiTemplateProposal;
}
