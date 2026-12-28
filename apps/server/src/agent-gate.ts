// The gate between the model and Pi's file and shell tools (#2572). A Pi extension looks at every tool call before it
// runs, asks the person when the rules say so (agent-permission.ts), and registers the seven tools again under their
// own names, so that each opens only the file, or starts only the shell, that was decided. `PiAgentHost` makes one gate
// per turn on this computer; a restricted turn has none of these tools.
import { constants, lstatSync, readdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import {
	type BashToolDetails,
	createBashToolDefinition,
	createEditToolDefinition,
	createFindToolDefinition,
	createGrepToolDefinition,
	createLsToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	detectSupportedImageMimeTypeFromFile,
	type ExtensionAPI,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Json } from "@fishcut/core/kernel";
import { causeText } from "@fishcut/core/providers";
import Type from "typebox";
import {
	type ConversationKey,
	PermissionModes,
	PermissionRequests,
} from "./agent-approvals.ts";
import { DecidedFile, makeFolders, moved, steadily } from "./agent-files.ts";
import {
	type Decision,
	decide,
	type PermissionScope,
	type Permit,
	permissionScope,
	type ToolCall,
} from "./agent-permission.ts";
import { realTarget } from "./agent-places.ts";
import { AgentShell, type ShellDoor } from "./agent-sandbox.ts";
import { StageApprovals } from "./agent-stage-approval.ts";
import type {
	BackgroundShellLaunch,
	BackgroundShellManager,
	BackgroundShellStartInput,
} from "./pi-background-shell.ts";
import { ToolFailure } from "./pi-tool.ts";
import {
	BASH_BACKGROUND_DESCRIPTION,
	BASH_BACKGROUND_PARAMETERS,
} from "./pi-tools.ts";

export interface GateOptions extends ConversationKey {
	/** Where a relative path starts and an unsandboxed command runs. */
	readonly cwd: string;
	/** The open project's folder; none in a conversation without a project. */
	readonly project?: string | undefined;
	readonly skillDirs: readonly string[];
	/** The daemon's socket, for a CLI in a command that runs outside the sandbox. */
	readonly socketPath?: string | undefined;
	/** Nobody can answer: a caller without a screen or a terminal. */
	readonly unattended?: boolean | undefined;
	/**
	 * The turn is a conversation's own response to its person, who may be asked to approve the script or the draft on a
	 * card (#2791). Left out by every other gate, as the one a worker subagent makes when no response runs (#2599).
	 */
	readonly response?: boolean | undefined;
	/** False once the project the turn works in is closed. */
	readonly usable?: (() => boolean) | undefined;
	/** Local background shell manager so `bash_background` runs through this turn's sandbox and approvals. */
	readonly backgroundShells?: BackgroundShellManager | undefined;
	/** The `fishcut` command of the turn's shell, for an agent that has no other way to Fishcut's tools. */
	readonly door?: ShellDoor | undefined;
	/**
	 * A conversation without a permission mode (an analysis project, #2541). Its shell stays in the sandbox and reaches the
	 * door only, and what another conversation would ask a person about is refused, whatever mode is saved.
	 */
	readonly restricted?: boolean | undefined;
}

/** The turn's decisions for an agent that runs its own tools and asks before each call (claude-tools.ts). */
export interface GatedCalls {
	/** How the call may run, once no person is needed or one allowed it. Throws why it may not. */
	decide(
		id: string,
		call: ToolCall,
		signal: AbortSignal | undefined,
	): Promise<Permit>;
	/** How an allowed command is started. */
	launch(
		where: NonNullable<Permit["shell"]>,
		command: string,
	): Promise<BackgroundShellLaunch>;
	/** The process group of a command that ran outside the sandbox: a person who stops the turn ends what is left of it. */
	left(group: number): void;
	/** A file that was made for this conversation to read. */
	issue(path: string): void;
}

export interface TurnGate {
	/**
	 * What a Pi session of the turn loads to get the gated tools. A session that the turn starts inside itself loads the
	 * same one: it then works in the same mode, folders, sandbox and queue of questions, and has no gate of its own.
	 */
	readonly extension: (api: ExtensionAPI) => void;
	/**
	 * The same permission mode, project boundary, sandbox and question queue as this turn, with a subagent's own
	 * relative-path working folder (`cwd`). Never registers `bash_background`.
	 */
	extensionFor(cwd: string): (api: ExtensionAPI) => void;
	readonly calls: GatedCalls;
	/** Stops what the turn's shell left behind; `stopped` when a person ended the turn. */
	end(stopped: boolean): void;
}

/** What every turn on this computer shares. One per daemon. */
export class AgentPermissions {
	readonly modes: PermissionModes;
	readonly requests = new PermissionRequests();
	/** The script and the draft that wait for the person (#2791). Apart from `requests`: YOLO answers those. */
	readonly stages = new StageApprovals();
	/** The response that runs on this computer in each project. A restricted one is not here. */
	readonly #turns = new Map<string, GateOptions>();
	/** Commands a person allowed for a conversation, by their exact text and folder. */
	readonly #commands = new Set<string>();
	/** The files where Pi saved a command's whole output, by conversation. */
	readonly #outputs = new Map<string, Set<string>>();

	constructor(
		private readonly dataDir: string,
		/** Another program than the system's `sandbox-exec` (tests). */
		private readonly sandboxProgram?: string,
	) {
		this.modes = new PermissionModes(dataDir);
	}

	/**
	 * Whether the response that runs in this project may ask its person: `nobody` for a caller without a screen or a
	 * terminal, `elsewhere` for a turn that is not this computer's (a phone, the remote address) or is restricted here
	 * (an 분석 프로젝트). These are the turns that ask no permission either.
	 */
	person(id: string): "here" | "nobody" | "elsewhere" {
		const turn = this.#turns.get(id);
		if (!turn) return "elsewhere";
		return turn.unattended ? "nobody" : "here";
	}

	turn(options: GateOptions): TurnGate {
		if (options.response && !options.restricted)
			this.#turns.set(options.id, options);
		const key = JSON.stringify([options.id, options.conversation]);
		const outputs = this.#outputs.get(key) ?? new Set<string>();
		this.#outputs.set(key, outputs);
		const scope = permissionScope({ ...options, dataDir: this.dataDir });
		const newShell = () =>
			new AgentShell({
				scope,
				dataDir: this.dataDir,
				socketPath: options.socketPath,
				program: this.sandboxProgram,
				door: options.door,
			});
		const shell = newShell();
		/** Read each time, so a change counts from the next decision. */
		const mode = () =>
			options.restricted ? "default" : this.modes.of(options);
		const same = (decision: Extract<Decision, { action: "ask" }>) =>
			JSON.stringify([
				decision.request.kind,
				decision.request.why,
				decision.permit,
				decision.command,
			]);

		// One session's part: the calls a person allowed in it, until they run. Two sessions of a turn may number their
		// calls alike, and a subagent may use a different working folder while keeping the parent's project boundary.
		const decisions = (sessionCwd: string) => {
			const realCwd = realTarget(sessionCwd);
			const sessionScope: PermissionScope =
				realCwd === scope.cwd
					? scope
					: { ...scope, cwd: realCwd, customCwd: true };

			const look = async (call: ToolCall): Promise<Decision> => {
				const sandbox =
					(call.tool === "bash" || call.tool === "bash_background") &&
					mode() !== "yolo" &&
					(await shell.ready());
				const decision = decide(call, mode(), sessionScope, {
					sandbox,
					issued: outputs,
				});
				return options.restricted && decision.action === "ask"
					? {
							action: "refuse",
							message:
								"This conversation has Fishcut's own tools only: no files of this computer and no command outside the sandbox. Do not try to reach them another way.",
						}
					: decision;
			};

			const allowed = new Map<string, string>();
			/** Why the call may not run, or undefined. */
			const admit = async (
				id: string,
				call: ToolCall,
				signal: AbortSignal | undefined,
			): Promise<string | undefined> => {
				allowed.delete(id);
				const decision = await look(call);
				if (decision.action === "run") return;
				if (decision.action === "refuse") return decision.message;
				const folder = decision.permit.target ?? sessionScope.cwd;
				const command =
					decision.command === undefined
						? undefined
						: JSON.stringify([key, folder, decision.command]);
				if (!command || !this.#commands.has(command)) {
					if (options.unattended)
						return `This needs the user's permission (${decision.request.why}) and nobody can answer here, so it was declined. Continue without it and tell the user what you could not do. They can answer in the Fishcut app or in \`fishcut\` in a terminal.`;
					const answer = await this.requests.ask(
						options.id,
						decision.request,
						signal,
						options.usable,
					);
					if (answer === "decline")
						return "The user did not allow this. Do not try it again or reach the same thing another way in this turn. Continue without it, or ask the user what they prefer.";
					if (answer === "conversation" && command) this.#commands.add(command);
				}
				allowed.set(id, same(decision));
			};

			/** Decides again right before the call runs: the mode, a link or a file may have changed since. */
			const permit = async (id: string, call: ToolCall): Promise<Permit> => {
				const decision = await look(call);
				if (decision.action === "run") return decision.permit;
				if (decision.action === "refuse") throw new Error(decision.message);
				if (allowed.get(id) === same(decision)) return decision.permit;
				throw new Error(
					"The permission mode or the file changed before this ran, so it did not run. Call the tool again.",
				);
			};
			return { sessionScope, admit, permit };
		};

		const makeExtension =
			(sessionCwd: string, includeBackground: boolean) =>
			(api: ExtensionAPI) => {
				const { sessionScope, admit, permit } = decisions(sessionCwd);
				api.on("tool_call", async (event, ctx) => {
					const reason = await admit(
						event.toolCallId,
						{ tool: event.toolName, input: event.input },
						ctx.signal,
					);
					return reason === undefined ? undefined : { block: true, reason };
				});
				for (const tool of gatedTools(
					sessionCwd,
					sessionScope.project,
					shell,
					permit,
					outputs,
					includeBackground && options.backgroundShells
						? {
								manager: options.backgroundShells,
								scopeId: options.id,
								usable: options.usable,
								newShell,
							}
						: undefined,
				))
					api.registerTool(tool);
			};

		const own = decisions(options.cwd);
		return {
			extension: makeExtension(options.cwd, true),
			extensionFor: (cwd) => makeExtension(cwd, false),
			calls: {
				decide: async (id, call, signal) => {
					const reason = await own.admit(id, call, signal);
					if (reason !== undefined) throw new Error(reason);
					return own.permit(id, call);
				},
				launch: (where, command) => shell.backgroundLaunch(where, command),
				left: (group) => shell.trackOutsidePid(group),
				issue: (path) => void outputs.add(realTarget(path)),
			},
			end: (stopped) => {
				// only what this gate put there: another gate of the project may end while a person is asked
				if (this.#turns.get(options.id) === options) {
					this.#turns.delete(options.id);
					this.stages.cancel(options.id);
				}
				shell.end(stopped);
			},
		};
	}
}

// ---------- the seven tools ----------

type Permission = (id: string, call: ToolCall) => Promise<Permit>;

const SHELL_NOTE =
	"Unless the user chose otherwise, commands run in a sandbox: they read the project, installed skills and programs, write only in the project and $TMPDIR (removed after your turn), and have no network and no Fishcut daemon. There, Fishcut's own files, .git and files that instruct agents are read-only, and no symbolic link can be made. Only when a command must leave the sandbox, set outside_sandbox to true with a short reason; the user sees the command and decides. Do not use it for what fishcut_cli or another tool does.";

function gatedTools(
	cwd: string,
	project: string | undefined,
	shell: AgentShell,
	permit: Permission,
	outputs: Set<string>,
	background?: {
		readonly manager: BackgroundShellManager;
		readonly scopeId: string;
		readonly usable?: (() => boolean) | undefined;
		/** Dedicated AgentShell per background task so sandboxed jobs can outlive the turn and clean up when done. */
		readonly newShell: () => AgentShell;
	},
): ToolDefinition[] {
	const target = async (id: string, call: ToolCall): Promise<string> => {
		const { target } = await permit(id, call);
		if (target === undefined) throw new Error("No file was decided.");
		return target;
	};
	/** With the file open, decided once more, then written. */
	const replace = async (
		id: string,
		call: ToolCall,
		path: string,
		file: DecidedFile,
		content: string,
	) => {
		await file.open();
		const { target, linked = false } = await permit(id, call);
		if (target !== path) throw moved();
		await file.replace(content, linked);
	};
	/** The same tool, its file or folder replaced by the decided one. */
	const gated = <T extends ToolDefinition>(
		tool: T,
		run: T["execute"],
	): ToolDefinition => ({ ...tool, execute: run });

	const inside = createBashToolDefinition(cwd, {
		operations: shell.operations("sandbox"),
		exposeSessionEnvironment: false,
	});
	const outside = createBashToolDefinition(cwd, {
		operations: shell.operations("outside"),
		exposeSessionEnvironment: false,
	});
	const bash = {
		...inside,
		description: `${inside.description} ${SHELL_NOTE}`,
		parameters: Type.Object({
			...inside.parameters.properties,
			outside_sandbox: Type.Optional(
				Type.Boolean({
					description:
						"Ask the user to run this command outside the sandbox. Default: false",
				}),
			),
			reason: Type.Optional(
				Type.String({
					description:
						"With outside_sandbox: why, in one short sentence in the user's language",
				}),
			),
		}),
	} as unknown as ToolDefinition;

	const read = createReadToolDefinition(cwd);
	const write = createWriteToolDefinition(cwd);
	const edit = createEditToolDefinition(cwd);
	const ls = createLsToolDefinition(cwd);
	const searches = [
		createGrepToolDefinition(cwd),
		createFindToolDefinition(cwd),
	];

	const backgroundTool: ToolDefinition | undefined = background
		? {
				name: "bash_background",
				label: "Start background shell command",
				description: BASH_BACKGROUND_DESCRIPTION,
				promptSnippet: BASH_BACKGROUND_DESCRIPTION,
				parameters: Type.Object(BASH_BACKGROUND_PARAMETERS, {
					additionalProperties: false,
				}),
				executionMode: "sequential",
				async execute(id, params, signal) {
					const input = params as BackgroundShellStartInput;
					let result: Json;
					try {
						signal?.throwIfAborted();
						if (background.usable && !background.usable())
							throw new ToolFailure(
								"project_closed",
								"This project is closed.",
							);
						const call = {
							tool: "bash_background",
							input: params as Record<string, unknown>,
						};
						const allowed = await permit(id, call);
						if (!allowed.shell) throw new Error("No shell was decided.");
						const taskShell = background.newShell();
						let started = false;
						try {
							const launch = await taskShell.backgroundLaunch(
								allowed.shell,
								input.command,
								allowed.target,
							);
							const task = background.manager.start(
								background.scopeId,
								cwd,
								input,
								{
									...launch,
									onEnd: (stopped) => taskShell.end(stopped),
								},
							);
							started = true;
							if (allowed.shell === "outside" && task.pid)
								taskShell.trackOutsidePid(task.pid);
							outputs.add(realTarget(task.log_path));
							result = { ok: true, task: task as unknown as Json };
						} finally {
							if (!started) taskShell.end(true);
						}
					} catch (error) {
						const code =
							error instanceof ToolFailure
								? error.code
								: signal?.aborted
									? "aborted"
									: "background_shell_failed";
						const message =
							error instanceof ToolFailure ? error.message : causeText(error);
						result = { ok: false, code, message };
					}
					return {
						content: [{ type: "text", text: JSON.stringify(result) }],
						details: result,
						isError: (result as { ok?: unknown } | null)?.ok === false,
					};
				},
			}
		: undefined;

	return [
		...(backgroundTool ? [backgroundTool] : []),
		gated(bash, async (id, params, signal, onUpdate, ctx) => {
			const call = { tool: "bash", input: params as Record<string, unknown> };
			const where = (await permit(id, call)).shell;
			if (!where) throw new Error("No shell was decided.");
			const { command, timeout } = params as {
				command: string;
				timeout?: number;
			};
			const result = await (where === "sandbox" ? inside : outside).execute(
				id,
				{ command, ...(timeout === undefined ? {} : { timeout }) },
				signal,
				onUpdate,
				ctx,
			);
			const saved = (result.details as BashToolDetails | undefined)
				?.fullOutputPath;
			if (saved) outputs.add(realTarget(saved));
			return result;
		}),
		gated(read as unknown as ToolDefinition, async (id, params, ...rest) => {
			const input = params as { path: string };
			const path = await target(id, { tool: "read", input });
			const file = new DecidedFile(path, constants.O_RDONLY);
			try {
				return await createReadToolDefinition(cwd, {
					operations: {
						access: async () => void (await file.open()),
						readFile: async () => (await file.open()).readFile(),
						createReadStream: (_path, options) => file.chunks(options.signal),
						detectImageMimeType: async () =>
							detectSupportedImageMimeTypeFromFile(
								`/dev/fd/${(await file.open()).fd}`,
							),
					},
				}).execute(id, { ...input, path }, ...rest);
			} finally {
				await file.close();
			}
		}),
		gated(write as unknown as ToolDefinition, async (id, params, ...rest) => {
			const input = params as { path: string; content: string };
			const path = await target(id, { tool: "write", input });
			const file = new DecidedFile(
				path,
				constants.O_WRONLY | constants.O_CREAT,
			);
			try {
				return await createWriteToolDefinition(cwd, {
					operations: {
						mkdir: async () => makeFolders(dirname(path)),
						writeFile: (_path, content) =>
							replace(id, { tool: "write", input }, path, file, content),
					},
				}).execute(id, { ...input, path }, ...rest);
			} finally {
				await file.close();
			}
		}),
		gated(edit as unknown as ToolDefinition, async (id, params, ...rest) => {
			const input = params as Parameters<typeof edit.execute>[1];
			const path = await target(id, { tool: "edit", input });
			const file = new DecidedFile(path, constants.O_RDWR);
			try {
				return await createEditToolDefinition(cwd, {
					operations: {
						access: async () => void (await file.open()),
						readFile: async () => (await file.open()).readFile(),
						writeFile: (_path, content) =>
							replace(id, { tool: "edit", input }, path, file, content),
					},
				}).execute(id, { ...input, path }, ...rest);
			} finally {
				await file.close();
			}
		}),
		gated(ls as unknown as ToolDefinition, async (id, params, ...rest) => {
			const input = params as { path?: string };
			const path = await target(id, { tool: "ls", input });
			const list = createLsToolDefinition(cwd, {
				operations: {
					exists: () =>
						lstatSync(path, { throwIfNoEntry: false }) !== undefined,
					// the folder itself, then its entries: only whether each is a folder is shown
					stat: (entry) => statSync(entry),
					readdir: () => readdirSync(path),
				},
			});
			return steadily(project, path, () =>
				list.execute(id, { ...input, path }, ...rest),
			);
		}),
		...searches.map((search) =>
			gated(
				search as unknown as ToolDefinition,
				async (id, params, ...rest) => {
					const input = params as { pattern: string; path?: string };
					const path = await target(id, { tool: search.name, input });
					// Pi reads such a character as a plain space and would search another folder.
					if (/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(path))
						throw new Error(
							`${search.name} cannot search a path with a special space character. Use ls and read.`,
						);
					return steadily(project, path, () =>
						(search as unknown as ToolDefinition).execute(
							id,
							{ ...input, path },
							...rest,
						),
					);
				},
			),
		),
	];
}
