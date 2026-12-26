// The chat's permission modes and the questions the daemon asks a person before a tool of Pi runs (#2572). What each
// mode runs, asks and refuses is decided in the daemon (apps/server/src/agent-permission.ts); this file is what the
// daemon, the web screens and the CLI say to each other about it. No Node import: the browser reads it too.

/** Set in every shell the agent starts, and sent on by a CLI that runs there, so the daemon knows who asks. */
export const AGENT_SHELL_ENV = "FISHCUT_AGENT_SHELL";
export const AGENT_SHELL_HEADER = "x-fishcut-agent-shell";

/** 권한 모드 (glossary). */
export const PI_PERMISSION_MODES = ["default", "yolo"] as const;
export type PiPermissionMode = (typeof PI_PERMISSION_MODES)[number];

export const PI_PERMISSION_MODE_LABELS: Readonly<
	Record<PiPermissionMode, string>
> = { default: "기본", yolo: "YOLO" };
/** What a mode does, in the picker's one line. The user chose these words (#2572). */
export const PI_PERMISSION_MODE_NOTES: Readonly<
	Record<PiPermissionMode, string>
> = {
	default: "프로젝트 안은 바로 실행, 밖은 승인",
	yolo: "승인 없이 실행. 유료 작업과 게시만 승인",
};

export const isPiPermissionMode = (value: unknown): value is PiPermissionMode =>
	PI_PERMISSION_MODES.some((mode) => mode === value);

/**
 * Words of the model or of a file, ready to show. A character that is invisible, drives a terminal or changes the
 * direction of the line is written as its code (`\u{202e}`), so what a person reads is what runs.
 */
export interface PiShownText {
	text: string;
	/** Some characters are written as codes. */
	altered?: true;
	/** How many characters are left out after `text`. Always shown with it; a command is never cut. */
	omitted?: number;
}

/** `once`: this call. `conversation`: this exact command, in this conversation, until the daemon ends. */
export const PI_PERMISSION_ANSWERS = [
	"once",
	"conversation",
	"decline",
] as const;
export type PiPermissionAnswer = (typeof PI_PERMISSION_ANSWERS)[number];

const ONCE_LABELS: Readonly<Record<PiPermissionRequest["kind"], string>> = {
	command: "이번만 실행",
	read: "이번만 읽기",
	write: "이번만 쓰기",
	tool: "이번만 실행",
};
/** What a button or a menu calls an answer to this kind of request. */
export const permissionAnswerLabel = (
	kind: PiPermissionRequest["kind"],
	answer: PiPermissionAnswer,
): string =>
	answer === "once"
		? ONCE_LABELS[kind]
		: answer === "conversation"
			? "이 대화에서 같은 명령 허용"
			: "거절";

export const isPiPermissionAnswer = (
	value: unknown,
): value is PiPermissionAnswer =>
	PI_PERMISSION_ANSWERS.some((answer) => answer === value);

/** Why a question is asked. The label is a whole sentence for the card and the terminal. */
export const PI_PERMISSION_WHY_LABELS = {
	outside_sandbox: "샌드박스 밖에서 실행하려고 합니다.",
	no_sandbox: "샌드박스를 쓸 수 없어 모든 명령을 묻습니다.",
	outside_project: "프로젝트와 스킬 폴더 밖의 파일입니다.",
	agent_instructions: "에이전트에게 주는 지침 파일입니다.",
	git: "Git 저장소의 파일입니다(.git, HEAD).",
	hard_link: "다른 이름으로도 연결된 파일이라 프로젝트 밖이 바뀔 수 있습니다.",
	unclassified: "권한을 정하지 않은 도구입니다.",
} as const;
export type PiPermissionWhy = keyof typeof PI_PERMISSION_WHY_LABELS;

interface Request {
	id: string;
	why: PiPermissionWhy;
	/** The answers this request takes. */
	answers: readonly PiPermissionAnswer[];
}

/** A shell command that would run outside the sandbox. */
export interface PiCommandRequest extends Request {
	kind: "command";
	/** The whole command; one too long to show is refused before it is asked. */
	command: PiShownText;
	/** The folder it runs in. */
	folder: PiShownText;
	/** What the model says it is for. Untrusted: the model may be repeating words of a file. */
	reason?: PiShownText;
}

/** A file or folder a tool would read. `path` has its links resolved: it is the file that is opened. */
export interface PiReadRequest extends Request {
	kind: "read";
	tool: string;
	path: PiShownText;
}

/** A file a tool would write. */
export interface PiWriteRequest extends Request {
	kind: "write";
	tool: string;
	path: PiShownText;
	/** What `write` puts in the file, or each replacement of `edit` as `-` and `+` lines. */
	content?: PiShownText;
}

/** A tool no rule covers. */
export interface PiToolRequest extends Request {
	kind: "tool";
	tool: string;
	/** The arguments as JSON. */
	input: PiShownText;
}

export type PiPermissionRequest =
	| PiCommandRequest
	| PiReadRequest
	| PiWriteRequest
	| PiToolRequest;

// Everything that is not seen or not seen as what it is: controls, direction marks, joiners, tags (Cf),
// halves of a pair, line and paragraph separators, characters a font draws as nothing, and spaces that are not U+0020.
const UNSEEN =
	/(?![\n\t ])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}]/gu;

export function shownText(raw: string, limit = Infinity): PiShownText {
	const characters = limit === Infinity ? undefined : Array.from(raw);
	const cut = characters !== undefined && characters.length > limit;
	const kept = cut ? characters.slice(0, limit).join("") : raw;
	const text = kept.replace(
		UNSEEN,
		(c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`,
	);
	return {
		text,
		...(text === kept ? {} : { altered: true as const }),
		...(cut ? { omitted: characters.length - limit } : {}),
	};
}

/** The one-line note that goes with a shown text, empty when it is whole and as written. */
export function shownNote(shown: PiShownText): string {
	return [
		shown.altered && "보이지 않는 문자를 \\u{...}로 적었습니다.",
		shown.omitted && `뒤의 ${shown.omitted}자를 줄였습니다.`,
	]
		.filter(Boolean)
		.join(" ");
}
