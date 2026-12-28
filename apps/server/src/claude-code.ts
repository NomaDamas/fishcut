// The Claude Code installed on this computer (#2826): where it is, its version, what it is signed in with, and how one
// run of it is started. The only file that knows its options, settings and variables, and it uses documented ones only.
// Fishcut runs the program the person installed, as it is. It never reads, keeps or passes on a credential: the sign-in
// and its renewal are Claude Code's own.
import { spawn } from "node:child_process";
import {
	accessSync,
	constants,
	existsSync,
	readFileSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { CLAUDE_CODE, type ClaudeCodeStatus } from "@fishcut/core/agent";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { safeExternalText } from "@fishcut/core/providers";
import { entries } from "./agent-places.ts";
import { apiError } from "./errors.ts";
import { atomicWriteFile } from "./storage.ts";

type Model = ReturnType<ModelRuntime["getAvailableSnapshot"]>[number];

/** The first version whose tools stay blocked when the hook that decides about them does not answer (`onFailure`). */
export const OLDEST_CLAUDE_CODE = "2.1.295";
/** Read when it is asked for, never imported: the public source and the release do not have the file. */
const ENABLED_FILE = join(import.meta.dir, "claude-code-enabled.json");
const CONNECTED_FILE = "agent-claude-code.json";
/** A look at the program itself; it asks no server. */
const LOOK_TIMEOUT_MS = 15_000;

/** The models a person picks, by the alias Claude Code knows them by: each is the newest one of its line. */
const model = (id: string, name: string): Model => ({
	id,
	name,
	api: CLAUDE_CODE,
	provider: CLAUDE_CODE,
	baseUrl: "",
	input: ["text", "image"],
	reasoning: true,
	thinkingLevelMap: {
		off: null,
		minimal: null,
		low: "low",
		medium: "medium",
		high: "high",
		xhigh: "xhigh",
		max: "max",
	},
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 0,
	maxTokens: 0,
});
export const CLAUDE_MODELS = [
	model("fable", "Claude Fable"),
	model("opus", "Claude Opus"),
	model("sonnet", "Claude Sonnet"),
	model("haiku", "Claude Haiku"),
] as const;
/** The model of the same line as one of Pi's `anthropic`, which goes on in its place once that one is not there. */
export function claudeLineOf(id: string | null | undefined): Model | undefined {
	const line = /^anthropic\/claude-[\d-]*([a-z]+)/.exec(id ?? "")?.[1];
	return CLAUDE_MODELS.find((model) => model.id === line);
}

// ---------- the program ----------

/** Where installers put it, below the home folder. An app opened from the Finder has none of them in its PATH. */
const HOME_FOLDERS = [
	".local/bin",
	".claude/local",
	".bun/bin",
	".npm-global/bin",
	".volta/bin",
	".local/share/pnpm",
	"Library/pnpm",
	".local/share/mise/shims",
	".asdf/shims",
];

function programFolders(env: NodeJS.ProcessEnv): string[] {
	const home = env.HOME || homedir();
	const nvm = join(home, ".nvm/versions/node");
	return [
		...(env.PATH ?? "").split(delimiter),
		...HOME_FOLDERS.map((folder) => join(home, folder)),
		"/opt/homebrew/bin",
		"/usr/local/bin",
		...entries(nvm).map(({ name }) => join(nvm, name, "bin")),
	].filter((folder) => isAbsolute(folder));
}

function findProgram(env: NodeJS.ProcessEnv): string | undefined {
	for (const folder of programFolders(env)) {
		const path = join(folder, "claude");
		try {
			accessSync(path, constants.X_OK);
			if (statSync(path).isFile()) return path;
		} catch {
			/* not here */
		}
	}
}

// ---------- the environment ----------

// The person's folders and network, and every variable that names a way to sign in, so that a turn uses the sign-in
// `claude auth status` tells of. Nothing else of the daemon's: it holds keys of other services, and one that was itself
// started from Claude Code has variables that tie a run to that session.
const KEPT =
	/^(HOME|USER|LOGNAME|LANG|LC_[A-Z]+|TZ|TMPDIR|(HTTPS?|ALL|NO)_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_[A-Z_]+|CLAUDE_CODE_SKIP_[A-Z_]+_AUTH|CLOUD_ML_REGION|(ANTHROPIC|AWS|AZURE|GOOGLE|GCLOUD|VERTEX)_[A-Z0-9_]+)$/i;

export function claudeEnv(
	env: NodeJS.ProcessEnv,
	program: string,
): Record<string, string> {
	const kept: Record<string, string> = {};
	for (const [key, value] of Object.entries(env))
		if (KEPT.test(key) && value !== undefined) kept[key] = value;
	return {
		HOME: homedir(),
		LANG: "en_US.UTF-8",
		...kept,
		TERM: "dumb",
		// one installed with npm is a script that looks for `node` next to it
		PATH: [
			...new Set([
				dirname(program),
				...(env.PATH ?? "").split(delimiter).filter(isAbsolute),
				"/usr/bin",
				"/bin",
				"/usr/sbin",
				"/sbin",
			]),
		].join(delimiter),
	};
}

// ---------- one run ----------

/** The app a run names as the one that started it. */
const clientApp = () => {
	try {
		const { version } = JSON.parse(
			readFileSync(join(PROGRAM_ROOT, "apps/desktop/package.json"), "utf8"),
		);
		return `fishcut/${version}`;
	} catch {
		return "fishcut";
	}
};

/** Waits for a paid approval or a render that `fishcut` started must not be cut off by the shell tool's two minutes. */
const SHELL_TIMEOUT_MS = 30 * 60_000;
const MAX_SHELL_TIMEOUT_MS = 2 * 60 * 60_000;
/** The hook waits for a person's answer. */
const HOOK_TIMEOUT_SECONDS = 24 * 60 * 60;

const RUN_ENV = {
	CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1",
	ENABLE_CLAUDEAI_MCP_SERVERS: "false",
	CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
	// the commands get their own shell and environment (claude-tools.ts); the person's shell files need not run first
	CLAUDE_CODE_SHELL: "/bin/bash",
	SHELL: "/bin/bash",
	BASH_DEFAULT_TIMEOUT_MS: String(SHELL_TIMEOUT_MS),
	BASH_MAX_TIMEOUT_MS: String(MAX_SHELL_TIMEOUT_MS),
} as const;

/**
 * The settings of a run. With `--setting-sources ""` these are the only ones besides an organization's: what a person
 * keeps for their own Claude Code (hooks, MCP servers, skills, memory, CLAUDE.md) does not mix into a conversation where
 * Fishcut must say what runs. `syncClaudeAiSkills` is left alone on purpose: turning it off moves skills the person has.
 */
function runSettings(hookSocket: string | undefined) {
	return {
		disableBundledSkills: true,
		autoMemoryEnabled: false,
		includeGitInstructions: false,
		disableClaudeAiConnectors: true,
		disableSkillShellExecution: true,
		skillOverrides: { "plugin-authoring": "off" },
		// a flagged request ends with what Claude Code says of it, not with another model
		switchModelsOnFlag: false,
		// a longer answer is saved, and read from its file in more calls; without this a page of Fishcut's guides would be
		bashOutputMaxChars: 50_000,
		...(hookSocket
			? {
					hooks: {
						PreToolUse: [
							{
								hooks: [
									{
										type: "command",
										command: "/usr/bin/curl",
										args: [
											"-sS",
											"--fail",
											"--noproxy",
											"*",
											"--unix-socket",
											hookSocket,
											"--data-binary",
											"@-",
											"http://fishcut/hook",
										],
										timeout: HOOK_TIMEOUT_SECONDS,
										onFailure: "block",
									},
								],
							},
						],
					},
				}
			: {}),
	};
}

export interface ClaudeRun {
	readonly model: string;
	readonly effort: string;
	/** Claude Code's own record of the conversation; none for a run that is never gone on with. */
	readonly session?: { readonly id: string; readonly resume: boolean };
	/** The tools of the run, each of its calls decided over `hookSocket`. */
	readonly tools: readonly string[];
	readonly hookSocket?: string;
	readonly pluginDir?: string;
	/** Added to Claude Code's own instructions. */
	readonly note: string;
}

export interface ClaudeCommand {
	readonly program: string;
	readonly args: readonly string[];
	readonly env: Record<string, string>;
}

/**
 * A Claude Code that was just looked at and can answer. Only this starts a run, so none starts of a version that would
 * let an undecided tool through.
 */
export interface ReadyClaude {
	command(run: ClaudeRun): ClaudeCommand;
}

const commandOf = (
	run: ClaudeRun,
	program: string,
	env: NodeJS.ProcessEnv,
): ClaudeCommand => ({
	program,
	env: {
		...claudeEnv(env, program),
		...RUN_ENV,
		CLAUDE_AGENT_SDK_CLIENT_APP: clientApp(),
	},
	args: [
		"-p",
		"--input-format",
		"stream-json",
		"--output-format",
		"stream-json",
		"--verbose",
		"--include-partial-messages",
		"--replay-user-messages",
		...(run.session
			? [run.session.resume ? "--resume" : "--session-id", run.session.id]
			: ["--no-session-persistence"]),
		"--model",
		run.model,
		"--effort",
		run.effort,
		"--permission-mode",
		"default",
		"--permission-prompts",
		"none",
		"--setting-sources",
		"",
		"--settings",
		JSON.stringify(runSettings(run.hookSocket)),
		"--strict-mcp-config",
		"--disallowedTools",
		"mcp__*",
		"--tools",
		run.tools.join(","),
		...(run.pluginDir ? ["--plugin-dir", run.pluginDir] : []),
		"--append-system-prompt",
		run.note,
	],
});

// ---------- the connection ----------

const versionOf = (said: string): string | undefined =>
	/^(\d+\.\d+\.\d+)/.exec(said.trim())?.[1];
/** Whether `version` is at least `oldest`. */
export function newEnough(
	version: string,
	oldest = OLDEST_CLAUDE_CODE,
): boolean {
	const [a, b] = [version, oldest].map((v) => v.split(".").map(Number));
	for (const [i, part] of (b ?? []).entries())
		if (a?.[i] !== part) return (a?.[i] ?? 0) > part;
	return true;
}

const CLOUDS: Readonly<Record<string, string>> = {
	bedrock: "Amazon Bedrock",
	mantle: "Amazon Bedrock",
	anthropicAws: "Claude Platform on AWS",
	vertex: "Google Cloud",
	anthropicGoogleCloud: "Google Cloud",
	foundry: "Microsoft Foundry",
};

/** What `claude auth status` says of the sign-in, without who it is. */
export function accountOf(
	said: Readonly<Record<string, unknown>>,
): NonNullable<ClaudeCodeStatus["account"]> {
	const { authMethod, apiProvider, subscriptionType: plan } = said;
	if (typeof apiProvider === "string" && apiProvider !== "firstParty")
		return {
			kind: "cloud",
			name: CLOUDS[apiProvider] ?? "클라우드 공급자",
		};
	if (authMethod === "claude.ai" || authMethod === "oauth_token")
		return {
			kind: "subscription",
			name:
				typeof plan === "string" && /^[a-z]{2,20}$/i.test(plan)
					? `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1).toLowerCase()}`
					: "Claude 계정",
		};
	return { kind: "api_key", name: "API 키" };
}

/** What `claude <args>` prints. It fails only when the program cannot be started or does not end. */
function ask(command: ClaudeCommand): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(command.program, command.args, {
			cwd: "/",
			env: command.env,
			stdio: ["ignore", "pipe", "ignore"],
			timeout: LOOK_TIMEOUT_MS,
			killSignal: "SIGKILL",
		});
		let said = "";
		child.stdout.on("data", (data) => {
			said = `${said}${data}`.slice(0, 64 * 1024);
		});
		child.once("error", reject);
		child.once("close", (_code, signal) =>
			signal ? reject(new Error(`claude ended by ${signal}`)) : resolve(said),
		);
	});
}

export interface ClaudeCodeDeps {
	/** Whether this build may run Claude Code at all; default the file next to this one. */
	readonly offered?: boolean;
	/** The daemon's environment, where the program and its sign-in are looked for. */
	readonly env?: NodeJS.ProcessEnv;
}

/** This computer's Claude Code and whether the person connected it to the AI 작업실. */
export class ClaudeCode {
	readonly #file: string;

	constructor(
		dataDir: string,
		private readonly deps: ClaudeCodeDeps = {},
	) {
		this.#file = join(dataDir, CONNECTED_FILE);
	}

	get #env(): NodeJS.ProcessEnv {
		return this.deps.env ?? process.env;
	}

	get offered(): boolean {
		return this.deps.offered ?? existsSync(ENABLED_FILE);
	}

	/** Anything in the file but a clear yes counts as not connected. */
	get connected(): boolean {
		if (!this.offered) return false;
		try {
			return JSON.parse(readFileSync(this.#file, "utf8"))?.connected === true;
		} catch {
			return false;
		}
	}

	#save(connected: boolean) {
		atomicWriteFile(this.#file, JSON.stringify({ connected }), 0o600);
	}

	/** The models the AI 작업실 offers of it. */
	get models(): readonly Model[] {
		return this.connected ? CLAUDE_MODELS : [];
	}

	/** It, once it can answer; throws what a person has to do first. */
	async ready(): Promise<ReadyClaude> {
		const { state, program = "" } = await this.#status();
		if (state !== "ready") throw notReady(state);
		return { command: (run) => commandOf(run, program, this.#env) };
	}

	async status(): Promise<Omit<ClaudeCodeStatus, "becomes_default">> {
		const { program: _where, ...status } = await this.#status();
		return status;
	}

	async #status(): Promise<
		Omit<ClaudeCodeStatus, "becomes_default"> & { program?: string }
	> {
		if (!this.offered)
			throw apiError(
				404,
				"claude_code_unavailable",
				"이 빌드에서는 AI 작업실이 Claude Code를 실행하지 않습니다.",
			);
		const program = findProgram(this.#env);
		const env = program ? claudeEnv(this.#env, program) : {};
		const about = async (...args: string[]) =>
			program ? ask({ program, args, env }).catch(() => "") : "";
		const version = versionOf(await about("--version"));
		const found = {
			needs: OLDEST_CLAUDE_CODE,
			connected: this.connected,
			...(version ? { version } : {}),
		};
		if (!program) return { ...found, state: "missing" };
		if (!version || !newEnough(version)) return { ...found, state: "old" };
		let said: Record<string, unknown> = {};
		try {
			said = JSON.parse(await about("auth", "status", "--json"));
		} catch {
			/* it says nothing that can be read: as good as signed out, and its own `claude auth login` tells more */
		}
		return said?.loggedIn === true
			? { ...found, state: "ready", account: accountOf(said), program }
			: { ...found, state: "signed_out" };
	}

	/** Remembers that the person wants its models, once it is `ready`. Nothing of its sign-in is kept. */
	connect(): void {
		this.#save(true);
	}

	/** Ends Fishcut's use of it. The sign-in stays Claude Code's. */
	disconnect(): void {
		if (existsSync(this.#file)) this.#save(false);
	}
}

const notReady = (state: Exclude<ClaudeCodeStatus["state"], "ready">) =>
	apiError(
		409,
		`claude_code_${state}`,
		{
			missing:
				"이 컴퓨터에서 Claude Code를 찾지 못했습니다. 설치한 뒤 다시 시도하세요.",
			old: `Claude Code ${OLDEST_CLAUDE_CODE} 이상이 필요합니다. 터미널에서 claude update를 실행한 뒤 다시 시도하세요.`,
			signed_out:
				"Claude Code에 로그인되어 있지 않습니다. 터미널에서 claude auth login을 실행한 뒤 다시 시도하세요.",
		}[state],
	);

/** What Claude Code said of a failure, for a person: whole, but for secrets, addresses and folders of this computer. */
export const claudeSaid = (text: unknown): string =>
	safeExternalText(text, 600);
