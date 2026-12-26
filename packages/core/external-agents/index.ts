// 외부 에이전트 연결 (#2591): a link named `fishcut` in an agent's user skill folder that points at this program folder's
// `.agents/skills/fishcut`. No MCP server. Node only, shared by the CLI and the daemon. The safety rules are those of
// scripts/tools/install_skill.py: nothing but Fishcut's own link is ever replaced or removed. The home folder and the
// program folder are parameters, so a test never touches the real ones.
import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	type Stats,
	symlinkSync,
	unlinkSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface ExternalAgentState {
	readonly id: string;
	readonly name: string;
	/** connected: a link to a Fishcut skill. missing: nothing there. conflict: something else is there. broken: a link to nothing. */
	readonly state: "connected" | "missing" | "conflict" | "broken";
	/** The link's place as a person reads it, for example "~/.claude/skills/fishcut". Empty for `other`. */
	readonly link: string;
	/** The program folder a connected link belongs to, when it is not this one (a checkout while the app runs). */
	readonly other_program?: string;
	/** The id of the agent whose own folder the link is in (Cursor reads Claude Code's): `disconnect` of this one leaves it. */
	readonly via?: string;
	/** Every link `disconnect` removes, as a person reads it. Empty when nothing in the agent's own folders is Fishcut's. */
	readonly removable: readonly string[];
	/** The names of the other agents that read one of those links. */
	readonly shared_with: readonly string[];
	/** What the person pastes into the agent. */
	readonly prompt: string;
}

export interface ExternalAgentOptions {
	readonly home: string;
	readonly programRoot: string;
	/** Whether a folder is on a read-only volume (a mounted DMG). A test passes its own. */
	readonly readOnly?: (path: string) => boolean;
}

interface Agent {
	readonly id: string;
	readonly name: string;
	/** The user skill folder `connect` writes, under the home folder. */
	readonly folder: string;
	/** Folders only this agent reads: a link there counts, and `disconnect` removes it too. */
	readonly own: readonly string[];
	/** Another agent's folders this one also reads: a link there counts, `disconnect` leaves it. */
	readonly also: readonly string[];
}

const CLAUDE = ".claude/skills";
const SHARED = ".agents/skills";
const CODEX = ".codex/skills";

// Each folder comes from the agent's own documentation (read 2026-12-23).
const AGENTS: readonly Agent[] = [
	// https://code.claude.com/docs/en/skills
	{
		id: "claude-code",
		name: "Claude Code",
		folder: CLAUDE,
		own: [],
		also: [],
	},
	// https://developers.openai.com/codex/skills ($HOME/.agents/skills); ~/.codex/skills is Codex's older folder
	{ id: "codex", name: "Codex", folder: SHARED, own: [CODEX], also: [] },
	// https://cursor.com/docs/skills
	{
		id: "cursor",
		name: "Cursor",
		folder: SHARED,
		own: [".cursor/skills"],
		also: [CLAUDE, CODEX],
	},
	// https://geminicli.com/docs/cli/skills
	{
		id: "gemini-cli",
		name: "Gemini CLI",
		folder: SHARED,
		own: [".gemini/skills"],
		also: [],
	},
	// https://antigravity.google/docs/skills
	{
		id: "antigravity",
		name: "Antigravity",
		folder: SHARED,
		own: [".gemini/config/skills"],
		also: [],
	},
	// https://docs.grok.com/build/features/skills-plugins-marketplaces
	{
		id: "grok",
		name: "Grok Build",
		folder: SHARED,
		own: [".grok/skills"],
		also: [],
	},
	// https://docs.github.com/en/copilot/concepts/agents/about-agent-skills
	{
		id: "copilot",
		name: "GitHub Copilot",
		folder: SHARED,
		own: [".copilot/skills"],
		also: [],
	},
	// https://opencode.ai/docs/skills/
	{
		id: "opencode",
		name: "OpenCode",
		folder: SHARED,
		own: [".config/opencode/skills"],
		also: [CLAUDE],
	},
];

const OTHER = { id: "other", name: "다른 에이전트" } as const;
const SKILL_NAME = "fishcut";
const SKILL = `.agents/skills/${SKILL_NAME}`;

export const EXTERNAL_AGENT_IDS: readonly string[] = [
	...AGENTS.map((a) => a.id),
	OTHER.id,
];

export class ExternalAgentError extends Error {
	constructor(
		readonly code:
			| "unknown_agent"
			| "no_skill_folder"
			| "app_not_installed"
			| "skill_conflict"
			| "skill_other_program"
			| "skill_broken_link"
			| "unsafe_path"
			| "skill_missing",
		message: string,
		/** The `external-agents` arguments that take what is in the way out, when it is Fishcut's own link. */
		readonly next?: readonly string[],
	) {
		super(message);
	}
}

/** fishcut.app's launcher, else the checkout's ./fishcut. */
export function programCliPath(programRoot: string): string {
	const app = join(programRoot, "bin", SKILL_NAME);
	return existsSync(app) ? app : join(programRoot, SKILL_NAME);
}

function onReadOnlyVolume(path: string): boolean {
	try {
		accessSync(path, constants.W_OK);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EROFS";
	}
}

/**
 * An app macOS runs from a temporary place: translocated, or still on its mounted DMG (a read-only volume; an app
 * installed on an external disk is writable and stays allowed). A link into it would break when it goes.
 */
export function transientProgram(
	programRoot: string,
	readOnly: (path: string) => boolean = onReadOnlyVolume,
): boolean {
	if (programRoot.includes("/AppTranslocation/")) return true;
	return (
		programRoot.startsWith("/Volumes/") &&
		programRoot.includes(".app/Contents/") &&
		readOnly(programRoot)
	);
}

function realOr(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

function lstatOr(path: string): Stats | undefined {
	try {
		return lstatSync(path);
	} catch (error) {
		// ENOTDIR: a parent is a file, which checkParents then names
		const { code } = error as NodeJS.ErrnoException;
		if (code === "ENOENT" || code === "ENOTDIR") return undefined;
		throw error;
	}
}

/** The program folder of a resolved path that is some Fishcut's skill, else undefined. */
function fishcutProgram(real: string): string | undefined {
	if (!real.endsWith(`${sep}${SKILL}`)) return undefined;
	const root = real.slice(0, -SKILL.length - 1);
	try {
		const text = readFileSync(join(real, "SKILL.md"), "utf8");
		return /^name:\s*fishcut\s*$/m.test(text) &&
			existsSync(join(root, "apps/cli/main.ts"))
			? root
			: undefined;
	} catch {
		return undefined;
	}
}

type Entry =
	| { readonly kind: "missing" | "ours" | "conflict" }
	| { readonly kind: "other"; readonly program: string }
	| { readonly kind: "broken"; readonly to: string };

function inspect(path: string, source: string): Entry {
	let stat: Stats;
	try {
		stat = lstatSync(path);
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		return { kind: code === "ENOENT" ? "missing" : "conflict" };
	}
	const real = realOr(path);
	if (real === source) return { kind: "ours" };
	if (!stat.isSymbolicLink()) return { kind: "conflict" };
	if (real === undefined) return { kind: "broken", to: readlinkSync(path) };
	const program = fishcutProgram(real);
	return program ? { kind: "other", program } : { kind: "conflict" };
}

function context(options: ExternalAgentOptions) {
	const home = resolve(options.home);
	const root = realOr(options.programRoot) ?? resolve(options.programRoot);
	return {
		home,
		root,
		source: join(root, SKILL),
		linkIn: (folder: string) => join(home, folder, SKILL_NAME),
		shown: (path: string) =>
			path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path,
	};
}
type Context = ReturnType<typeof context>;

const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

function connectPrompt(agent: Agent, c: Context): string {
	const cli = quoted(programCliPath(c.root));
	return [
		`Fishcut 영상 편집 스킬을 ${agent.name}에 연결해 주세요.`,
		"",
		"1. 이 명령을 실행해 주세요.",
		`   ${cli} external-agents connect ${agent.id}`,
		"2. 이미 다른 것이 있다고 명령이 멈추면 덮어쓰거나 지우지 말고, 메시지에 나온 경로를 저에게 알려 주세요.",
		`3. 연결되면 ${c.shown(c.linkIn(agent.folder))}/SKILL.md 를 읽고 ${cli} health 를 실행한 뒤, 무엇을 부탁할 수 있는지 한 줄로 알려 주세요.`,
		"",
		"영상 제작은 아직 시작하지 마세요.",
	].join("\n");
}

function otherPrompt(c: Context): string {
	return [
		"Fishcut으로 영상을 만들고 편집하는 방법을 읽어 주세요.",
		"",
		`1. 스킬 문서: ${quoted(join(c.source, "SKILL.md"))}`,
		`2. Fishcut CLI: ${quoted(programCliPath(c.root))}`,
		"3. 문서를 읽고 CLI의 health 를 실행한 뒤, 무엇을 부탁할 수 있는지 한 줄로 알려 주세요.",
		"",
		"파일이나 링크를 만들거나 바꾸지 말고, 영상 제작은 아직 시작하지 마세요.",
	].join("\n");
}

const foldersOf = (agent: Agent) => [agent.folder, ...agent.own, ...agent.also];

/** The names of the agents other than `id` that read one of these folders. */
const readersOf = (id: string, folders: readonly string[]): string[] =>
	AGENTS.filter(
		(a) => a.id !== id && foldersOf(a).some((f) => folders.includes(f)),
	).map((a) => a.name);

/** What `disconnect` removes: the Fishcut links in the folder `connect` writes and in those only this agent reads. */
function ownLinks(agent: Agent, c: Context) {
	const seen = new Set<string | undefined>();
	const folders = [agent.folder, ...agent.own].filter((folder) => {
		const link = c.linkIn(folder);
		if (!fishcutLink(link, c)) return false;
		// Codex's older folder is often a link to the shared one: the same link again, not a second one
		const real = realOr(dirname(link));
		if (seen.has(real)) return false;
		seen.add(real);
		return true;
	});
	return {
		links: folders.map(c.linkIn),
		readers: readersOf(agent.id, folders),
	};
}

function stateOf(agent: Agent, c: Context): ExternalAgentState {
	const found = foldersOf(agent).map((folder) => {
		const path = c.linkIn(folder);
		return { folder, path, entry: inspect(path, c.source) };
	});
	const own = ownLinks(agent, c);
	const base = {
		id: agent.id,
		name: agent.name,
		removable: own.links.map(c.shown),
		shared_with: own.readers,
		prompt: connectPrompt(agent, c),
	};
	const linked =
		found.find((f) => f.entry.kind === "ours") ??
		found.find((f) => f.entry.kind === "other");
	if (linked) {
		const { folder, path, entry } = linked;
		const via = agent.also.includes(folder)
			? AGENTS.find((a) => a.folder === folder || a.own.includes(folder))?.id
			: undefined;
		return {
			...base,
			state: "connected",
			link: c.shown(path),
			...(entry.kind === "other"
				? { other_program: c.shown(entry.program) }
				: {}),
			...(via ? { via } : {}),
		};
	}
	const target = c.linkIn(agent.folder);
	const kind = found[0]?.entry.kind;
	return {
		...base,
		state: kind === "conflict" || kind === "broken" ? kind : "missing",
		link: c.shown(target),
	};
}

/** Every agent and whether it reads a Fishcut skill. Reads links only. */
export function externalAgentStates(
	options: ExternalAgentOptions,
): ExternalAgentState[] {
	const c = context(options);
	return [
		...AGENTS.map((agent) => stateOf(agent, c)),
		{
			...OTHER,
			state: "missing",
			link: "",
			removable: [],
			shared_with: [],
			prompt: otherPrompt(c),
		},
	];
}

export function externalAgentState(
	id: string,
	options: ExternalAgentOptions,
): ExternalAgentState {
	const state = externalAgentStates(options).find((s) => s.id === id);
	if (!state) throw unknown(id);
	return state;
}

const unknown = (id: string) =>
	new ExternalAgentError(
		"unknown_agent",
		`unknown agent "${id}" (one of ${EXTERNAL_AGENT_IDS.join(", ")})`,
	);

function agentOf(id: string): Agent {
	const agent = AGENTS.find((a) => a.id === id);
	if (agent) return agent;
	if (id === OTHER.id)
		throw new ExternalAgentError(
			"no_skill_folder",
			"Fishcut knows no skill folder for another agent: print its text with external-agents prompt other",
		);
	throw unknown(id);
}

/** The names of the other agents that read the folder `agent` connects in: one link serves them all. */
export const sharingAgents = (id: string): string[] =>
	readersOf(id, [agentOf(id).folder]);

/** Rejects a link or a non-folder on the way to the link, the home folder itself included (as install_skill.py does). */
function checkParents(link: string, home: string): void {
	for (let dir = dirname(link); ; dir = dirname(dir)) {
		const stat = lstatOr(dir);
		if (stat?.isSymbolicLink())
			throw new ExternalAgentError(
				"unsafe_path",
				`${dir} is a link, so nothing is written or removed through it; change the folder it points at yourself`,
			);
		if (stat && !stat.isDirectory())
			throw new ExternalAgentError("unsafe_path", `${dir} is not a folder`);
		if (dir === home || dir === dirname(dir)) return;
	}
}

/** Throws unless the link can go, so that several are removed together or not at all. */
function checkRemovable(link: string, c: Context): void {
	checkParents(link, c.home);
	accessSync(dirname(link), constants.W_OK);
}

/** The skill this program folder offers: a real folder with a regular SKILL.md, no link on the way. */
function checkSource(c: Context): void {
	const file = join(c.source, "SKILL.md");
	if (realOr(c.source) !== c.source || !lstatOr(file)?.isFile())
		throw new ExternalAgentError(
			"skill_missing",
			`this program folder has no Fishcut skill to link (${c.source})`,
		);
}

/** A dangling link into a fishcut.app that moved or went: only Fishcut's app has this path. */
const formerAppSkill = (to: string) =>
	to.endsWith(`.app/Contents/Resources/fishcut/${SKILL}`);

/** Whether `path` is a link of Fishcut's: to some Fishcut's skill, or a dangling one that pointed at one. */
function fishcutLink(path: string, c: Context): boolean {
	if (!lstatOr(path)?.isSymbolicLink()) return false;
	const real = realOr(path);
	return real === undefined
		? readlinkSync(path).endsWith(`/${SKILL}`)
		: real === c.source || fishcutProgram(real) !== undefined;
}

export interface ConnectResult {
	readonly agent: ExternalAgentState;
	/** false: it was linked to this program folder already and nothing was written. */
	readonly created: boolean;
}

/** Puts the new link in the old one's place in one step: whatever fails, a link is there. */
function swapLink(source: string, link: string): void {
	const made = `${link}.${process.pid}`;
	symlinkSync(source, made, "dir");
	try {
		renameSync(made, link);
	} catch (error) {
		unlinkSync(made);
		throw error;
	}
}

/**
 * Links this program folder's skill into the agent's skill folder. With `replace` it takes the place of the links to
 * another Fishcut (another program folder, or one that is gone); those in the agent's other folders go last, once the new
 * link is there.
 */
export function connectExternalAgent(
	id: string,
	options: ExternalAgentOptions,
	replace = false,
): ConnectResult {
	const agent = agentOf(id);
	const c = context(options);
	if (transientProgram(c.root, options.readOnly))
		throw new ExternalAgentError(
			"app_not_installed",
			"fishcut.app runs from a disk image or a temporary place, so a link to it would break. Move fishcut.app to the Applications folder, open it from there and connect again",
		);
	checkSource(c);
	const now = stateOf(agent, c);
	if (now.state === "connected" && !now.other_program)
		return { agent: now, created: false };
	const takeOver = ["connect", agent.id, "--replace"];
	if (now.other_program && (now.via || !replace)) {
		// a link in another agent's folder is that agent's to give up
		const next = now.via ? ["disconnect", now.via] : takeOver;
		throw new ExternalAgentError(
			"skill_other_program",
			`${now.link} links the Fishcut of another program folder (${now.other_program}). Nothing was changed; external-agents ${next.join(" ")} ${now.via ? "removes that link first" : "links this one instead"}`,
			next,
		);
	}
	const link = c.linkIn(agent.folder);
	const replaceable = () => {
		checkParents(link, c.home);
		const entry = inspect(link, c.source);
		if (entry.kind === "missing" || entry.kind === "ours") return entry.kind;
		if (entry.kind === "broken" && formerAppSkill(entry.to)) return "former";
		if (replace && fishcutLink(link, c)) return "former";
		if (entry.kind === "broken") {
			const ours = fishcutLink(link, c);
			throw new ExternalAgentError(
				"skill_broken_link",
				`${link} is a link to nothing (${entry.to}). Nothing was changed; ${ours ? `external-agents ${takeOver.join(" ")} links this one instead` : "it is not Fishcut's to remove"}`,
				ours ? takeOver : undefined,
			);
		}
		throw new ExternalAgentError(
			"skill_conflict",
			`${link} is already something else. Nothing was changed: it is never replaced`,
		);
	};
	replaceable();
	const older = replace
		? ownLinks(agent, c).links.filter((path) => path !== link)
		: [];
	for (const path of older) checkRemovable(path, c);
	mkdirSync(dirname(link), { recursive: true });
	// again: another program may have written while the folder was made
	const kind = replaceable();
	if (kind === "former") swapLink(c.source, link);
	else if (kind === "missing") symlinkSync(c.source, link, "dir");
	for (const path of older) unlinkSync(path);
	return { agent: stateOf(agent, c), created: kind !== "ours" };
}

export interface DisconnectResult {
	readonly agent: ExternalAgentState;
	/** The removed links as a person reads them. */
	readonly removed: readonly string[];
	/** The names of the other agents that read one of them. */
	readonly shared_with: readonly string[];
}

export function disconnectExternalAgent(
	id: string,
	options: ExternalAgentOptions,
): DisconnectResult {
	const agent = agentOf(id);
	const c = context(options);
	const own = ownLinks(agent, c);
	for (const path of own.links) checkRemovable(path, c);
	for (const path of own.links) unlinkSync(path);
	return {
		agent: stateOf(agent, c),
		removed: own.links.map(c.shown),
		shared_with: own.readers,
	};
}
