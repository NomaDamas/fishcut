// What a tool call of the chat's agent may do (#2572): run, ask a person, or be refused. One function decides,
// `decide`, from the call, the permission mode and the folders of the conversation. It reads the file system (links,
// hard links, names) and changes nothing. The rules as a table and what they do not cover: apps/server/README.md
// 「권한 모드」. The gate that asks and runs the answer is agent-gate.ts, the shell's sandbox agent-sandbox.ts.
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type PiPermissionMode,
	type PiPermissionRequest,
	type PiPermissionWhy,
	shownText,
} from "@fishcut/core/agent";
import { defaultDataDir } from "@fishcut/core/data-folder";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	DOCUMENT_FILE,
	type Guard,
	OWNED_NAMES,
	orderName,
	ownedName,
} from "@fishcut/core/project";
import {
	entries,
	entry,
	followed,
	guardedPlaces,
	hops,
	realTarget,
	within,
} from "./agent-places.ts";
import { PRODUCTION_GUIDE_PATHS } from "./pi-production-guide.ts";

/** What the caller of a turn is. */
export interface AgentCaller {
	/** A window or the socket of this computer, with no proxy and no public address in between. */
	readonly onThisComputer?: boolean | undefined;
}

/**
 * The one place that says which turns get Pi's own tools (files and shell) and so a permission mode. Every other turn is
 * the restricted session of #2565 whatever mode is stored: a phone, the remote address and a proxy, and on this computer
 * the chat of an analysis project (#2541), which `projectSession` in agent-routes.ts says is not this computer's.
 */
export const hasLocalTools = (caller: AgentCaller | undefined): boolean =>
	caller?.onThisComputer === true;

/** The folders of one conversation, every path real (`realTarget`). */
export interface PermissionScope {
	/** The open project's folder; none in a conversation without a project, where no folder is free to write. */
	readonly project?: string;
	/** Where a relative path starts, as Pi resolves it. */
	readonly cwd: string;
	/** The daemons' data folders: this one's and the default one. */
	readonly data: readonly string[];
	/** Folders of installed skills. */
	readonly skills: readonly string[];
	/** The program's own guides: files and folders. */
	readonly guides: readonly string[];
	/** True when a subagent chose a different working folder than its parent turn. */
	readonly customCwd?: boolean;
}

export function permissionScope(options: {
	readonly project?: string | undefined;
	readonly cwd: string;
	readonly dataDir: string;
	readonly skillDirs: readonly string[];
}): PermissionScope {
	const home = realTarget(homedir());
	const project = options.project && realTarget(options.project);
	return {
		// A project that is the home folder or holds it would make everything in it free.
		...(project && !within(project, home) ? { project } : {}),
		cwd: realTarget(options.cwd),
		data: [
			...new Set([realTarget(options.dataDir), realTarget(defaultDataDir())]),
		],
		skills: installedSkills(options.skillDirs, home),
		guides: [
			join(PROGRAM_ROOT, ".agents/skills"),
			join(PROGRAM_ROOT, "docs/production"),
			...PRODUCTION_GUIDE_PATHS.map((path) => join(PROGRAM_ROOT, path)),
		].map(realTarget),
	};
}

/** The skill folders, and the folder of each skill installed there as a link. */
function installedSkills(dirs: readonly string[], home: string): string[] {
	const found = new Set<string>();
	for (const dir of dirs) {
		found.add(realTarget(dir));
		for (const item of entries(dir)) {
			if (!item.isSymbolicLink()) continue;
			const skill = realTarget(join(dir, item.name));
			if (
				!within(skill, home) &&
				entry(join(skill, "SKILL.md")) &&
				![...found].some((root) => within(root, skill))
			)
				found.add(skill);
		}
	}
	return [...found];
}

export interface ToolCall {
	readonly tool: string;
	readonly input: Readonly<Record<string, unknown>>;
}

/** How an allowed call runs. */
export interface Permit {
	/** `bash`: inside the sandbox or outside it. */
	readonly shell?: "sandbox" | "outside";
	/** A file tool: the real path the decision was made for, and the only one it may open. */
	readonly target?: string;
	/** The file had another name when this was decided, and may still be written. */
	readonly linked?: true;
}

type Question<T> = T extends unknown ? Omit<T, "id" | "answers"> : never;
export type Decision =
	| { readonly action: "run"; readonly permit: Permit }
	| {
			readonly action: "ask";
			readonly request: Question<PiPermissionRequest>;
			readonly permit: Permit;
			/** The command as it runs, for "this exact command in this conversation". */
			readonly command?: string;
	  }
	| { readonly action: "refuse"; readonly message: string };

/**
 * Fishcut's own tools. They reach the project through the daemon's commands and keep their own gates (paid approval,
 * production stages), so no mode asks about them. A tool that is not here and not one of Pi's file and shell tools asks
 * in the default mode: whoever adds one decides here.
 */
const FISHCUT_TOOLS: ReadonlySet<string> = new Set([
	"project_create",
	"project_inspect",
	"media_search",
	"timeline_inspect",
	"timeline_plan",
	"command_propose",
	"command_apply",
	"undo",
	"fishcut_guide",
	"fishcut_cli",
	"reference_look",
	"reference_questions",
	"reference_answer",
	"subagent_review",
	"template_propose",
	"subagent_run",
	"bash_status",
	"bash_stop",
]);
const READ_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);
const WRITE_TOOLS: ReadonlySet<string> = new Set(["write", "edit"]);

/** The longest command a person is asked about. It is always shown whole, so a longer one is refused. */
export const MAX_ASKED_COMMAND = 16_000;
const MAX_SHOWN_REASON = 500;
const MAX_SHOWN_CONTENT = 4_000;

export function decide(
	{ tool, input }: ToolCall,
	mode: PiPermissionMode,
	scope: PermissionScope,
	/** Whether a command can run in the sandbox now, and the files Pi itself made for this conversation to read. */
	now: { readonly sandbox: boolean; readonly issued?: ReadonlySet<string> },
): Decision {
	const free = mode === "yolo";
	if (tool === "bash" || tool === "bash_background")
		return shell(tool, input, free, scope, now.sandbox);
	if (READ_TOOLS.has(tool) || WRITE_TOOLS.has(tool)) {
		const given = input.path;
		if (given !== undefined && typeof given !== "string")
			return refuse('"path" must be a string.');
		try {
			const path = absolutePath(tool, given || ".", scope.cwd);
			const target = realTarget(path);
			return READ_TOOLS.has(tool)
				? reading(tool, target, free, scope, now.issued)
				: writing(tool, input, path, target, free, scope);
		} catch (error) {
			// also a part of the path that changed while it was looked at
			return refuse(
				`The path could not be resolved (${(error as NodeJS.ErrnoException).code ?? "invalid path"}).`,
			);
		}
	}
	if (free || FISHCUT_TOOLS.has(tool)) return run({});
	return {
		action: "ask",
		permit: {},
		request: {
			kind: "tool",
			why: "unclassified",
			tool: shownText(tool, 100).text,
			input: shownText(JSON.stringify(input, null, 2) ?? "", MAX_SHOWN_CONTENT),
		},
	};
}

const run = (permit: Permit): Decision => ({ action: "run", permit });
const refuse = (message: string): Decision => ({ action: "refuse", message });

function shell(
	tool: "bash" | "bash_background",
	input: ToolCall["input"],
	free: boolean,
	scope: PermissionScope,
	sandbox: boolean,
): Decision {
	const { command, reason } = input;
	if (typeof command !== "string" || !command.trim())
		return refuse('"command" must be a non-empty string.');
	if (command.includes("\0"))
		return refuse("A command cannot hold a NUL character.");
	let target: string | undefined;
	if (tool === "bash_background" && input.cwd !== undefined) {
		if (typeof input.cwd !== "string" || !input.cwd.trim())
			return refuse('"cwd" must be a non-empty string.');
		if (input.cwd.includes("\0"))
			return refuse("A folder cannot hold a NUL character.");
		try {
			target = realTarget(resolve(scope.cwd, input.cwd));
		} catch (error) {
			return refuse(
				`The folder could not be resolved (${(error as NodeJS.ErrnoException).code ?? "invalid path"}).`,
			);
		}
	}
	const cwdOutside =
		target !== undefined
			? !scope.project || !within(scope.project, target)
			: scope.customCwd === true &&
				(!scope.project || !within(scope.project, scope.cwd));
	const folder =
		target ?? (cwdOutside ? scope.cwd : (scope.project ?? scope.cwd));
	if (free) return run({ shell: "outside", ...(target ? { target } : {}) });
	if (sandbox && input.outside_sandbox !== true && !cwdOutside)
		return run({ shell: "sandbox", ...(target ? { target } : {}) });
	if (Array.from(command).length > MAX_ASKED_COMMAND)
		return refuse(
			`A person must see the whole command before it runs outside the sandbox, and this one is longer than ${MAX_ASKED_COMMAND} characters. Write it to a script in the project and ask to run that script.`,
		);
	return {
		action: "ask",
		permit: { shell: "outside", ...(target ? { target } : {}) },
		command,
		request: {
			kind: "command",
			why: sandbox ? "outside_sandbox" : "no_sandbox",
			command: shownText(command),
			folder: shownText(folder),
			...(typeof reason === "string" && reason.trim()
				? { reason: shownText(reason.trim(), MAX_SHOWN_REASON) }
				: {}),
		},
	};
}

function reading(
	tool: string,
	target: string,
	free: boolean,
	scope: PermissionScope,
	issued: ReadonlySet<string> | undefined,
): Decision {
	const permit = { target };
	if (
		free ||
		(scope.project && within(scope.project, target)) ||
		[...scope.skills, ...scope.guides].some((root) => within(root, target)) ||
		(tool === "read" && issued?.has(target))
	)
		return run(permit);
	return {
		action: "ask",
		permit,
		request: {
			kind: "read",
			why: "outside_project",
			tool,
			path: shownText(target),
		},
	};
}

function writing(
	tool: string,
	input: ToolCall["input"],
	path: string,
	target: string,
	free: boolean,
	scope: PermissionScope,
): Decision {
	// The real file, and the path as it reads at each link on the way to it.
	const places = [target, ...hops(path).seen];
	const guards = guardsOf(places, target, scope);
	const owned = OWNER.find(([guard]) => guards.has(guard));
	if (owned) return refuse(owned[1]);
	const file = entry(target);
	const linked = file?.isFile() === true && file.nlink > 1;
	const permit = { target, ...(linked ? { linked } : {}) };
	if (free) return run(permit);
	const why: PiPermissionWhy | undefined = guards.has("git")
		? "git"
		: guards.has("agent_instructions")
			? "agent_instructions"
			: !scope.project || !within(scope.project, target)
				? "outside_project"
				: linked
					? "hard_link"
					: undefined;
	if (!why) return run(permit);
	const content = writtenText(tool, input);
	return {
		action: "ask",
		permit,
		request: {
			kind: "write",
			why,
			tool,
			path: shownText(target),
			...(content === undefined
				? {}
				: { content: shownText(content, MAX_SHOWN_CONTENT) }),
		},
	};
}

function writtenText(
	tool: string,
	input: ToolCall["input"],
): string | undefined {
	if (tool === "write")
		return typeof input.content === "string" ? input.content : undefined;
	if (!Array.isArray(input.edits)) return undefined;
	const marked = (mark: string, text: unknown) =>
		String(text ?? "")
			.split("\n")
			.map((line) => `${mark} ${line}`)
			.join("\n");
	return input.edits
		.map((edit: { oldText?: unknown; newText?: unknown } | null) =>
			[marked("-", edit?.oldText), marked("+", edit?.newText)].join("\n"),
		)
		.join("\n\n");
}

// ---------- the file a tool opens, and who owns it ----------

/**
 * The absolute path one of Pi's tools means by `given`: the same steps as Pi's own path rules (`@` prefix, `~`, `file:`,
 * spaces that are not U+0020, and for `read` the other spellings macOS gives a screenshot).
 */
function absolutePath(tool: string, given: string, cwd: string): string {
	let path = given.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
	if (path.startsWith("@")) path = path.slice(1);
	if (path === "~" || path.startsWith("~/"))
		path = join(homedir(), path.slice(1));
	else if (path.startsWith("file://")) path = fileURLToPath(path);
	path = isAbsolute(path) ? join(path) : join(cwd, path);
	if (tool === "read" && !entry(path)) {
		const meridiem = path.replace(/ (AM|PM)\./gi, "\u202f$1.");
		const quoted = path.replace(/'/g, "\u2019");
		path = [meridiem, quoted].find((other) => entry(other)) ?? path;
	}
	return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The file one of Pi's tools opens for `given`. The tool is handed this path and opens nothing else, so a difference
 * from Pi's rules changes which file is found, not what is allowed.
 */
export const targetOf = (tool: string, given: string, cwd: string): string =>
	realTarget(absolutePath(tool, given, cwd));

/** Why a file tool never writes a file of Fishcut's, naming what to use instead. */
const OWNER: readonly (readonly [Guard | "data", string])[] = [
	[
		"stages",
		"This file records a person's approvals of the production stages. Use fishcut_cli stage start or stage done. No permission mode writes it directly.",
	],
	[
		"document",
		"Fishcut's daemon owns this file. Change the video with command_propose and command_apply, or with fishcut_cli apply. No permission mode writes it directly.",
	],
	[
		"data",
		"This is the Fishcut daemon's own data folder. Use fishcut_cli for what it holds. No permission mode writes it directly.",
	],
];

/** Everyone who has a say in a write to `target`, by the names on the way, the places links lead to and the file itself. */
function guardsOf(
	places: readonly string[],
	target: string,
	scope: PermissionScope,
): Set<Guard | "data"> {
	const found = new Set<Guard | "data">();
	const add = (guard: Guard | "data" | undefined) => {
		if (guard) found.add(guard);
	};
	const parts = (root: string, path: string) => relative(root, path).split(sep);
	const file = followed(target);
	const sameFile = (other: string) => {
		const it = file && followed(other);
		return !!it && it.dev === file.dev && it.ino === file.ino;
	};
	// a file of the project's own under a name that says nothing: a hard link
	const addSame = (project: string) => {
		for (const name of OWNED_NAMES)
			if (sameFile(join(project, name))) add(ownedName([name]));
	};
	for (const path of places) {
		const inProject = !!scope.project && within(scope.project, path);
		// A project may itself be below a folder of such a name: in a project only the names below its folder count.
		add(
			orderName(
				parts(inProject ? (scope.project ?? sep) : sep, path),
				() => entry(path)?.isDirectory() === true,
			),
		);
		if (scope.project && inProject) add(ownedName(parts(scope.project, path)));
		const projects = fishcutProjects(path);
		for (const project of projects)
			add(ownedName(parts(project, path).slice(0, 1)));
		if (scope.skills.some((folder) => within(folder, path)))
			add("agent_instructions");
		// A project kept in the data folder is a project; the rest of that folder is the daemon's.
		else if (
			scope.data.some(
				(data) =>
					within(data, path) &&
					![...projects, ...(inProject ? [scope.project ?? ""] : [])].some(
						(project) => project !== data && within(data, project),
					),
			)
		)
			add("data");
		for (const project of projects) addSame(project);
	}
	if (scope.project) {
		addSame(scope.project);
		for (const { path, guard } of guardedPlaces(scope.project))
			if (places.some((place) => within(path, place))) add(guard);
	}
	return found;
}

/** The Fishcut projects `path` is in: every folder above it that holds a document and its state. */
function fishcutProjects(path: string): string[] {
	const found: string[] = [];
	for (let at = path; dirname(at) !== at; at = dirname(at)) {
		const folder = dirname(at);
		if (
			entry(join(folder, DOCUMENT_FILE)) &&
			followed(join(folder, ".fishcut"))?.isDirectory()
		)
			found.push(folder);
	}
	return found;
}
