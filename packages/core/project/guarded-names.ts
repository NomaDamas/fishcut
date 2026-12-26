// The names a project folder keeps for Fishcut, an agent and Git. A received project bundle may put no file under one
// (#2628), and the chat agent's permission rules read the same lists (#2572). A name counts at any depth. This file
// judges names only and never reads the disk.
import { STAGE_STATE_FILE } from "./stages.ts";

/** The saved video document of a project folder. */
export const DOCUMENT_FILE = "document.json";
/** A project folder with this file is a CapCut draft project: the daemon reads and writes the draft it names. */
export const DRAFT_LINK_FILE = "link.json";
/** Held by the one process writing a draft project's draft; a stale one is taken over under the break suffix. */
export const DRAFT_LOCK_FILE = "edit.lock";
export const LOCK_BREAK_SUFFIX = ".break";

/** Who owns a file: Fishcut (its document, a person's approvals), an agent's instructions, or Git. */
export type Guard = "document" | "stages" | "agent_instructions" | "git";

/** The state of a project that the daemon or a person's approval owns. */
export const OWNED_NAMES = [
	DOCUMENT_FILE,
	STAGE_STATE_FILE,
	DRAFT_LINK_FILE,
	DRAFT_LOCK_FILE,
	`${DRAFT_LOCK_FILE}${LOCK_BREAK_SUFFIX}`,
];
export const OWNED_PREFIXES = [".fishcut", `.${DOCUMENT_FILE}.`];
/** Folders and files an agent takes its instructions, or programs to run, from. */
export const INSTRUCTION_FOLDERS = [
	".agents",
	".claude",
	".codex",
	".cursor",
	".gemini",
	".omp",
	".pi",
];
export const INSTRUCTION_FILES = [
	".mcp.json",
	"agents.md",
	"agents.override.md",
	"claude.md",
	"claude.local.md",
	"gemini.md",
	"skill.md",
];
export const GIT_FOLDER = ".git";
/** A folder is a repository to Git only with this file, so without it nobody can make one whose settings run programs. */
export const GIT_HEAD = "HEAD";

/**
 * A name as the Mac's file system compares names: `AGENTS.md`, `agents.md` and `AGENTſ.md` are one file, and so are
 * `stages.json` and `ﬆages.json` (APFS folds case fully). Characters some volumes leave out of the comparison are
 * dropped. Used only to widen what is asked or refused, never to call something inside the project.
 */
export const foldName = (name: string): string =>
	name
		.normalize("NFKC")
		.replace(/\p{Default_Ignorable_Code_Point}/gu, "")
		.toUpperCase()
		.toLowerCase()
		.normalize("NFKC");

const OWNED = OWNED_NAMES.map(foldName);
const PREFIXES = OWNED_PREFIXES.map(foldName);
const HEAD = foldName(GIT_HEAD);

/** Whether the names of a path below a project's folder say that Fishcut keeps its state there. */
export function ownedName(
	parts: readonly string[],
): "document" | "stages" | undefined {
	const names = parts.map(foldName);
	if (names.includes(foldName(STAGE_STATE_FILE))) return "stages";
	return names.some(
		(name) =>
			OWNED.includes(name) ||
			PREFIXES.some((prefix) => name.startsWith(prefix)),
	)
		? "document"
		: undefined;
}

/**
 * Whether the names of a path below some folder say that Git or another agent takes orders from it. A last name `HEAD`
 * counts unless it is a folder; only a caller that can look at the disk knows that (`lastIsFolder`).
 */
export function orderName(
	parts: readonly string[],
	lastIsFolder: () => boolean = () => false,
): "agent_instructions" | "git" | undefined {
	const names = parts.map(foldName);
	const last = names.at(-1) ?? "";
	if (names.includes(GIT_FOLDER)) return "git";
	if (last === HEAD && !lastIsFolder()) return "git";
	return INSTRUCTION_FILES.includes(last) ||
		INSTRUCTION_FOLDERS.some((name) => names.includes(name))
		? "agent_instructions"
		: undefined;
}
