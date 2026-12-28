// What one turn of Claude Code has of Fishcut (#2826), in a private folder that goes with the turn:
//   hook.sock   Claude Code asks here before each of its tools runs. The answer is the decision a tool call of Pi gets
//               (agent-gate.ts), so a person answers the same card. An allowed file tool gets the real path that was
//               decided; an allowed command gets a script that starts it in Fishcut's sandbox, or outside it.
//   door.sock   the turn's `fishcut` command asks here, and this conversation's own tools answer, with their own gates
//               for paid jobs and production stages. The sandbox opens this socket and nothing else.
//   plugin/     a pointer to every skill. Claude Code would run the hooks and commands a skill's file can hold outside
//               the sandbox, so it gets the pointer and reads the file itself with a tool that is decided.
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
	ImageContent,
	ToolCall as PiToolCall,
} from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import type {
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { type PiCliActivity, piCliActivity } from "@fishcut/core/agent";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { causeText } from "@fishcut/core/providers";
import { parseSkill } from "@fishcut/core/skill-file";
import type { GatedCalls } from "./agent-gate.ts";
import {
	PROJECT_GUIDE,
	WORK_GUIDE,
	WORKSPACE_CLI_GUIDE,
	WORKSPACE_GUIDE,
} from "./agent-guide.ts";
import type { ToolCall } from "./agent-permission.ts";
import { realTarget, within } from "./agent-places.ts";
import { DOOR_ENV, type ShellDoor, word } from "./agent-sandbox.ts";
import { commandsWithInput } from "./pi-production-cli.ts";
import { readProductionSkill } from "./pi-production-guide.ts";
import { readSkills } from "./skills.ts";
import { ANALYSIS_GUIDE } from "./template-proposal.ts";

// ---------- the folder ----------

/** `sun_path` of macOS holds 104 bytes with its end. */
const MAX_SOCKET_PATH = 103;

export interface ClaudePlace {
	readonly folder: string;
	readonly hookSocket: string;
	/** For the gate: its sandbox lets the turn's commands through this door. */
	readonly door: ShellDoor;
}

/** Makes the folder of a turn. It is made before the gate, whose sandbox has to know the door. */
export function claudePlace(): ClaudePlace {
	const make = (base: string) => mkdtempSync(join(base, "fishcut-claude-"));
	let folder = make(realpathSync.native(tmpdir()));
	const at = (name: string) => join(folder, name);
	if (Buffer.byteLength(at("door.sock")) > MAX_SOCKET_PATH) {
		rmSync(folder, { recursive: true, force: true });
		folder = make("/private/tmp");
	}
	for (const name of ["bin", "answers", "calls"]) mkdirSync(at(name));
	writeFileSync(at("bin/fishcut"), COMMAND);
	chmodSync(at("bin/fishcut"), 0o755);
	return {
		folder,
		hookSocket: at("hook.sock"),
		door: { bin: at("bin"), socket: at("door.sock"), answers: at("answers") },
	};
}

const CALL_ENV = "FISHCUT_CALL";
const CALL_HEADER = "x-fishcut-call";
const FAILED = 422;

// The arguments and the input travel as bytes, each argument ended by NUL, so nothing in them is read as shell text.
// The input is taken only by a command that uses one: in a loop it is the loop's.
const COMMAND = `#!/bin/bash
# Fishcut's command inside one turn of the AI 작업실. The daemon runs this conversation's tools for it.
input=
case "$1 $2" in ${commandsWithInput()
	.map((path) => `"${path}"`)
	.join("|")}) input=1 ;; esac
for word; do case "$word" in -|*=-) input=1 ;; esac; done
{
	printf '%d\\0' "$#"
	[ "$#" = 0 ] || printf '%s\\0' "$@"
	[ -z "$input" ] || cat
} | /usr/bin/curl -s --noproxy '*' --fail-with-body --unix-socket "$${DOOR_ENV}" -H "${CALL_HEADER}: $${CALL_ENV}" --data-binary @- http://fishcut/
case $? in
0) exit 0 ;;
22) exit 1 ;; # the daemon answered, and the answer is a failure
*) echo "fishcut: Fishcut does not answer this command any more." >&2; exit 1 ;;
esac
`;

// ---------- the skills ----------

/** A skill as the agent finds it: the folder holds its SKILL.md. */
export interface ClaudeSkill {
	readonly name: string;
	readonly description: string;
	readonly folder: string;
}
const PLUGIN = "fishcut";
/** Fishcut's own skill, and the installed ones that are turned on. */
export function claudeSkills(dataDir: string): ClaudeSkill[] {
	const { path, content } = readProductionSkill();
	return [
		{
			...parseSkill(PLUGIN, content),
			folder: dirname(join(PROGRAM_ROOT, path)),
		},
		...readSkills(dataDir)
			.skills.filter(({ name }) => name !== PLUGIN)
			.map((skill) => ({
				...skill,
				folder: join(dataDir, "skills", skill.name),
			})),
	];
}

/** A plugin whose skills only name the file to read. */
function writePlugin(dir: string, skills: readonly ClaudeSkill[]): void {
	mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
	writeFileSync(
		join(dir, ".claude-plugin/plugin.json"),
		JSON.stringify({
			name: PLUGIN,
			version: "1.0.0",
			description: "Fishcut's production skill and the skills installed in it",
		}),
	);
	for (const { name, description, folder } of skills) {
		const skill = join(dir, "skills", name);
		mkdirSync(skill, { recursive: true });
		writeFileSync(
			join(skill, "SKILL.md"),
			[
				"---",
				// JSON strings are YAML strings, and hold a text of somebody else's on one line
				`name: ${JSON.stringify(name)}`,
				`description: ${JSON.stringify(description)}`,
				"---",
				`Read \`${join(folder, "SKILL.md")}\` with the Read tool and follow it where it fits the request. The paths it names start at \`${folder}\`.`,
				"",
			].join("\n"),
		);
	}
}

// ---------- the words Claude Code gets of Fishcut ----------

/** What a conversation has open: a project, nothing yet, or a reference video in analysis (#2541), without files. */
export type ClaudeConversation = "project" | "workspace" | "analysis";

/**
 * Added to Claude Code's own instructions: where its words go, how Fishcut is reached, and what every agent of the
 * AI 작업실 is told (agent-guide.ts).
 */
export const claudeNote = (conversation: ClaudeConversation): string =>
	[
		"You are working inside Fishcut, a desktop app for making and editing short vertical videos. The user reads your words in its chat panel, not in a terminal. Work in the user's language, keep your words short, and carry the requested production work through to its result.",
		"Fishcut's command is `fishcut` in Bash. `fishcut <arguments>` runs its CLI, and `fishcut` alone lists what it can do here. `fishcut tool` lists Fishcut's other tools, `fishcut tool <name> --help` shows the parameters of one, and `fishcut tool <name> '<JSON>'` runs it (with `-` in place of the JSON it reads its input). Where a guide says fishcut_cli, that is `fishcut <arguments>`; any other tool it names is `fishcut tool <name>`. A picture in an answer is saved as a file: open it with Read.",
		...{
			project: [
				"The project is open, and `fishcut` works in it. Read the workflow in the skill fishcut:fishcut before you make or edit a video.",
				...PROJECT_GUIDE,
			],
			workspace: [...WORKSPACE_GUIDE, ...WORKSPACE_CLI_GUIDE],
			analysis: [
				ANALYSIS_GUIDE,
				"In this conversation Bash is for `fishcut` alone, and Read opens only the pictures it gives.",
			],
		}[conversation],
		...(conversation === "analysis"
			? []
			: [
					"Fishcut decides about every tool call, and asks the user before one reaches outside the project. A command runs in Fishcut's sandbox: it reads the project, installed skills and programs, writes only in the project and $TMPDIR, and has no network. 'Operation not permitted' there means the sandbox stopped it. Only when a command must leave the sandbox, set dangerouslyDisableSandbox and say why in `description`, in the user's language: the user sees both and decides. Each command starts in the working directory again; `cd` lasts for its own command. Fishcut owns document.json, stages.json and .fishcut/: change what they hold with `fishcut`. A refused call is a decision: do not reach the same thing another way.",
				]),
		"Paid jobs ask the user by themselves, and only the user publishes.",
		WORK_GUIDE,
	].join("\n\n");

// ---------- the calls ----------

/** Claude Code's tools as the gate knows them. */
const AS_GATED: Readonly<
	Record<string, (input: Record<string, unknown>) => ToolCall>
> = {
	Bash: ({ command, description, dangerouslyDisableSandbox: outside }) => ({
		tool: "bash",
		input: {
			command,
			...(outside === true
				? { outside_sandbox: true, reason: description }
				: {}),
		},
	}),
	Read: ({ file_path: path }) => ({ tool: "read", input: { path } }),
	Write: ({ file_path: path, content }) => ({
		tool: "write",
		input: { path, content },
	}),
	Edit: ({ file_path: path, old_string: oldText, new_string: newText }) => ({
		tool: "edit",
		input: { path, edits: [{ oldText, newText }] },
	}),
};
/** The tools as the list of what a turn did names them. Claude Code calls its subagent tool by both names. */
const SHOWN: Readonly<Record<string, string>> = {
	Bash: "bash",
	Read: "read",
	Write: "write",
	Edit: "edit",
	Skill: "fishcut_guide",
	Agent: "subagent_run",
	Task: "subagent_run",
};
export const shownTool = (name: string): string | undefined => SHOWN[name];

/** Claude Code's tools in a conversation. */
export const claudeToolNames = (
	conversation: ClaudeConversation,
): readonly string[] =>
	conversation === "analysis"
		? ["Bash", "Read"]
		: ["Bash", "Read", "Edit", "Write", "Skill", "Agent"];

/** Claude Code has its own subagents, and no command of a turn goes on without it. */
const NOT_OFFERED: ReadonlySet<string> = new Set([
	"bash_background",
	"bash_status",
	"bash_stop",
	"subagent_run",
]);

/** One use of a Fishcut tool. */
export interface FishcutCall {
	readonly id: string;
	readonly tool: string;
	readonly operation?: PiCliActivity;
	/** The call of the shell tool whose command it is. */
	readonly shell?: string;
}
export interface FishcutCalls {
	began(call: FishcutCall): void;
	ended(call: FishcutCall, failed: boolean, answer: unknown): void;
}

/** Who asked, and until when. */
interface Asked {
	readonly signal: AbortSignal;
	readonly shell?: string;
}

type HookAnswer =
	| { permissionDecision: "allow"; updatedInput?: Record<string, unknown> }
	| { permissionDecision: "deny"; permissionDecisionReason: string };
const deny = (permissionDecisionReason: string): HookAnswer => ({
	permissionDecision: "deny",
	permissionDecisionReason,
});

const EXTENSIONS: Readonly<Record<string, string>> = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
	"image/gif": "gif",
};

export interface ClaudeToolsOptions {
	readonly conversation: ClaudeConversation;
	readonly gate: GatedCalls;
	readonly tools: readonly ToolDefinition[];
	readonly skills: readonly ClaudeSkill[];
	/** What answers: some tools look at what it can do. */
	readonly model: ExtensionToolContext["model"];
	readonly calls: FishcutCalls;
}

export class ClaudeTools {
	readonly names: readonly string[];
	readonly pluginDir: string | undefined;
	readonly #tools: ReadonlyMap<string, ToolDefinition>;
	readonly #skills: ReadonlySet<string>;
	readonly #servers: { stop(closeActive: boolean): unknown }[];
	readonly #ending = new AbortController();
	/** The calls the hook allowed, and the script of each command that ran outside the sandbox. */
	readonly #allowed = new Set<string>();
	readonly #outside = new Map<string, string>();
	/** The commands that turned out to be Fishcut's own. */
	readonly #fishcut = new Set<string>();
	#count = 0;
	#last: Promise<unknown> = Promise.resolve();
	readonly #running = new Set<Promise<unknown>>();
	#closing: Promise<void> | undefined;

	constructor(
		readonly place: ClaudePlace,
		private readonly options: ClaudeToolsOptions,
	) {
		this.names = claudeToolNames(options.conversation);
		this.#tools = new Map(
			options.tools
				.filter((tool) => !NOT_OFFERED.has(tool.name))
				.map((tool) => [tool.name, tool]),
		);
		const skills = this.names.includes("Skill") ? options.skills : [];
		this.#skills = new Set(skills.map(({ name }) => `${PLUGIN}:${name}`));
		if (skills.length) {
			this.pluginDir = join(place.folder, "plugin");
			writePlugin(this.pluginDir, skills);
		}
		const serve = (
			unix: string,
			answer: (req: Request, signal: AbortSignal) => Promise<Response>,
		) =>
			Bun.serve<undefined>({
				unix,
				maxRequestBodySize: 4 * 1024 * 1024,
				fetch: (req: Request) =>
					answer(req, AbortSignal.any([this.#ending.signal, req.signal])),
				error: (error: Error) =>
					new Response(causeText(error), { status: 500 }),
				// Bun's types leave this out for a Unix socket, but it counts there too: after 10 seconds without it, a call
				// that waits for a person or a render is cut off
				...({ idleTimeout: 0 } as object),
			});
		this.#servers = [
			serve(place.hookSocket, (req, signal) => this.#hook(req, signal)),
			serve(place.door.socket, (req, signal) => this.#door(req, signal)),
		];
	}

	/** Whether the hook was asked about this call and allowed it. */
	allowed(id: string): boolean {
		return this.#allowed.has(id);
	}
	/** Whether this command used `fishcut`, which is told for itself. */
	usedFishcut(id: string): boolean {
		return this.#fishcut.has(id);
	}

	/** Remembers the processes a command started outside the sandbox, or of all that still run. */
	ended(id?: string): void {
		for (const [call, script] of this.#outside) {
			if (id !== undefined && call !== id) continue;
			if (id !== undefined) this.#outside.delete(call);
			try {
				const group = Number(readFileSync(`${script}.group`, "utf8").trim());
				if (group > 1) this.options.gate.left(group);
			} catch {
				/* it did not start */
			}
		}
	}

	/** Ends every question and Fishcut call that still waits here, then the folder. */
	close(): Promise<void> {
		this.#closing ??= (async () => {
			this.#ending.abort();
			for (const server of this.#servers) server.stop(true);
			await Promise.allSettled(this.#running);
			rmSync(this.place.folder, { recursive: true, force: true });
		})();
		return this.#closing;
	}

	// ---------- hook.sock ----------

	async #hook(req: Request, signal: AbortSignal): Promise<Response> {
		const call = (await req.json()) as Record<string, unknown>;
		const answer = await this.#decide(call, signal);
		if (answer.permissionDecision === "allow")
			this.#allowed.add(String(call.tool_use_id));
		return Response.json({
			hookSpecificOutput: { hookEventName: "PreToolUse", ...answer },
		});
	}

	async #decide(
		call: Record<string, unknown>,
		signal: AbortSignal,
	): Promise<HookAnswer> {
		const { tool_name: name, tool_use_id: id } = call;
		const input = call.tool_input as Record<string, unknown>;
		if (
			typeof name !== "string" ||
			typeof id !== "string" ||
			!input ||
			typeof input !== "object"
		)
			return deny("This tool call could not be read.");
		if (!this.names.includes(name === "Task" ? "Agent" : name))
			return deny(`${name} is not part of Fishcut's AI 작업실.`);
		if (name === "Skill")
			return this.#skills.has(String(input.skill))
				? { permissionDecision: "allow" }
				: deny("Only the fishcut: skills are used here.");
		if (name === "Agent" || name === "Task") {
			// it works here, under the same hook: no copy of the project, no other computer, and not longer than the turn
			const { isolation: _where, run_in_background: _when, ...task } = input;
			return { permissionDecision: "allow", updatedInput: task };
		}
		const gated = AS_GATED[name]?.(input);
		if (!gated) return deny(`${name} is not part of Fishcut's AI 작업실.`);
		if (name === "Read" && isOwnResult(call, gated.input.path))
			return { permissionDecision: "allow" };
		try {
			const permit = await this.options.gate.decide(id, gated, signal);
			signal.throwIfAborted();
			if (name !== "Bash") {
				if (permit.target === undefined)
					throw new Error("No file was decided.");
				return {
					permissionDecision: "allow",
					updatedInput: { ...input, file_path: permit.target },
				};
			}
			if (!permit.shell) throw new Error("No shell was decided.");
			const { dangerouslyDisableSandbox: _outside, ...rest } = input;
			return {
				permissionDecision: "allow",
				updatedInput: {
					...rest,
					command: await this.#script(id, permit.shell, String(input.command)),
				},
			};
		} catch (error) {
			return deny(
				error instanceof Error ? error.message : "It could not be decided.",
			);
		}
	}

	/** The command that runs the decided one: its sandbox, folder and environment are in a file the sandbox cannot write. */
	async #script(
		id: string,
		where: "sandbox" | "outside",
		command: string,
	): Promise<string> {
		const { program, args, cwd, env } = await this.options.gate.launch(
			where,
			command,
		);
		const file = join(this.place.folder, "calls", `${++this.#count}.sh`);
		if (where === "outside") this.#outside.set(id, file);
		writeFileSync(
			file,
			[
				`cd ${word(cwd)} || exit 1`,
				...(where === "outside"
					? [`/bin/ps -o pgid= -p $$ > ${word(`${file}.group`)}`]
					: []),
				`exec /usr/bin/env -i ${Object.entries({ ...env, [CALL_ENV]: id })
					.map(([key, value]) => word(`${key}=${value}`))
					.join(" ")} ${[program, ...args].map(word).join(" ")}`,
				"",
			].join("\n"),
			{ mode: 0o600, flag: "wx" },
		);
		return `/bin/bash --norc --noprofile ${word(file)}`;
	}

	// ---------- door.sock ----------

	async #door(req: Request, signal: AbortSignal): Promise<Response> {
		const { argv, stdin } = spoken(Buffer.from(await req.arrayBuffer()));
		const shell = req.headers.get(CALL_HEADER);
		if (shell) this.#fishcut.add(shell);
		const { failed, text } = await this.#answer(argv, stdin, {
			signal,
			...(shell ? { shell } : {}),
		});
		return new Response(`${text}\n`, { status: failed ? FAILED : 200 });
	}

	async #answer(
		argv: readonly string[],
		stdin: string | undefined,
		asked: Asked,
	): Promise<{ failed: boolean; text: string }> {
		const [first, name, given] = argv;
		if (first !== "tool") {
			const answer = await this.#run("fishcut_cli", { argv, stdin }, asked);
			return argv.length
				? answer
				: {
						...answer,
						text: `${answer.text}\nfishcut tool lists this conversation's other tools.`,
					};
		}
		if (name === undefined)
			return {
				failed: false,
				text: [...this.#tools.values()]
					.filter((tool) => tool.name !== "fishcut_cli")
					.map((tool) => `${tool.name}: ${tool.description}`)
					.join("\n"),
			};
		const tool = this.#tools.get(name);
		if (!tool || argv.length > 3)
			return {
				failed: true,
				text: tool
					? `usage: fishcut tool ${name} '<JSON>', or fishcut tool ${name} --help`
					: `There is no tool ${name} here. fishcut tool lists them.`,
			};
		if (given === "--help")
			return {
				failed: false,
				text: `${tool.description}\nParameters (JSON schema): ${JSON.stringify(tool.parameters)}`,
			};
		let params: unknown;
		try {
			params = JSON.parse((given === "-" ? stdin : given)?.trim() || "{}");
		} catch (error) {
			return {
				failed: true,
				text: `The parameters are not JSON (${causeText(error)}).`,
			};
		}
		return this.#run(name, params, asked);
	}

	/** Runs a tool the way Pi does: its parameters checked first, and one at a time unless it may run beside others. */
	async #run(
		name: string,
		params: unknown,
		{ signal, shell }: Asked,
	): Promise<{ failed: boolean; text: string }> {
		const tool = this.#tools.get(name);
		if (!tool)
			return {
				failed: true,
				text: "Fishcut's CLI does not run in this conversation. fishcut tool lists the tools.",
			};
		const call: PiToolCall = {
			type: "toolCall",
			id: crypto.randomUUID(),
			name,
			arguments: Object.fromEntries(
				Object.entries(Object(params)).filter(
					([, value]) => value !== undefined,
				),
			) as PiToolCall["arguments"],
		};
		let checked: Record<string, unknown>;
		try {
			checked = validateToolArguments(tool, call);
		} catch (error) {
			return {
				failed: true,
				text: error instanceof Error ? error.message : causeText(error),
			};
		}
		const operation =
			name === "fishcut_cli" ? piCliActivity(checked.argv) : undefined;
		const told: FishcutCall = {
			id: call.id,
			tool: name,
			...(operation ? { operation } : {}),
			...(shell ? { shell } : {}),
		};
		const execute = async () => {
			signal.throwIfAborted();
			this.options.calls.began(told);
			let answer: Awaited<ReturnType<ToolDefinition["execute"]>> | undefined;
			try {
				answer = await tool.execute(
					call.id,
					checked as never,
					signal,
					undefined,
					{
						model: this.options.model,
					} as ExtensionToolContext,
				);
				return answer;
			} finally {
				this.options.calls.ended(
					told,
					!answer || answer.isError === true,
					answer?.details,
				);
			}
		};
		const turn =
			tool.executionMode === "parallel" ? execute() : this.#last.then(execute);
		if (tool.executionMode !== "parallel") this.#last = turn.catch(() => {});
		this.#running.add(turn);
		try {
			const answer = await turn;
			return {
				failed: answer.isError === true,
				text: answer.content
					.map((part) =>
						part.type === "text" ? part.text : this.#picture(part),
					)
					.join("\n"),
			};
		} catch (error) {
			return { failed: true, text: causeText(error) };
		} finally {
			this.#running.delete(turn);
		}
	}

	#picture({ data, mimeType }: ImageContent): string {
		const file = join(
			this.place.door.answers,
			`${++this.#count}.${EXTENSIONS[mimeType] ?? "png"}`,
		);
		writeFileSync(file, Buffer.from(data, "base64"), { flag: "wx" });
		this.options.gate.issue(file);
		return `Picture: ${file} (open it with Read)`;
	}
}

/** What the turn's `fishcut` sent: how many arguments, each of them, then the input. */
function spoken(body: Buffer): { argv: string[]; stdin?: string } {
	const until = (from: number) => {
		const end = body.indexOf(0, from);
		if (end < 0) throw new Error("the command was cut off");
		return end;
	};
	let at = until(0);
	const count = Number(body.toString("utf8", 0, at));
	const argv: string[] = [];
	for (let i = 0; i < count; i++) {
		const end = until(at + 1);
		argv.push(body.toString("utf8", at + 1, end));
		at = end;
	}
	const stdin = body.toString("utf8", at + 1);
	return { argv, ...(stdin ? { stdin } : {}) };
}

/** An answer too long for the conversation, which Claude Code saved next to its record of it for Claude to read. */
function isOwnResult(call: Record<string, unknown>, path: unknown): boolean {
	const { transcript_path: record, session_id: session } = call;
	if (
		typeof record !== "string" ||
		typeof session !== "string" ||
		typeof path !== "string" ||
		!/^[0-9a-f-]{36}$/.test(session)
	)
		return false;
	try {
		return within(
			realTarget(join(dirname(record), session, "tool-results")),
			realTarget(path),
		);
	} catch {
		return false;
	}
}
