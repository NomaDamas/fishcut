import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { PI_THINKING_LEVELS, type PiThinkingLevel } from "@fishcut/core/agent";
import type { ApplyResult, Command } from "@fishcut/core/commands";
import {
	documentDuration,
	guidesReport,
	newId,
	type VideoDocument,
} from "@fishcut/core/document";
import { type Json, truthy } from "@fishcut/core/kernel";
import { causeText } from "@fishcut/core/providers";
import { maxBytes } from "@fishcut/core/skill-file";
import Type, { type Static } from "typebox";
import type { StageAsks } from "./agent-stage-approval.ts";
import { apiError } from "./errors.ts";
import type { BackgroundShellManager } from "./pi-background-shell.ts";
import {
	type NewProject,
	oneNewProject,
	type ProductionApprovalRequest,
	runProductionCli,
	runWorkspaceCli,
} from "./pi-production-cli.ts";
import {
	listProductionGuides,
	paginateGuide,
	readProductionGuide,
} from "./pi-production-guide.ts";
import { referenceTools } from "./pi-reference-tools.ts";
import { ToolFailure, tool, WithPictures } from "./pi-tool.ts";
import type { Project } from "./project.ts";
import { readSkillFile, readSkills } from "./skills.ts";

const PAGE_SIZE = 24;
const MAX_COMMANDS = 16;
const MAX_BATCH_BYTES = 16_384;
export const MAX_SUBAGENT_REVIEW_BYTES = 32_768;
export const MAX_SUBAGENT_TASK_BYTES = 32_768;
const MAX_FRAMES_SHEET_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

export type SubagentReviewRunner = (
	input: { prompt: string; content: string },
	signal?: AbortSignal,
) => Promise<string>;

export type SubagentWorkerMode = "readonly" | "coding";

export interface SubagentWorkerInput {
	task: string;
	role?: string;
	mode?: SubagentWorkerMode;
	model?: string;
	thinking_level?: PiThinkingLevel;
	cwd?: string;
	max_turns?: number;
	timeout_seconds?: number;
}

export interface SubagentWorkerResult {
	role: string;
	mode: SubagentWorkerMode;
	model: string;
	thinking_level: PiThinkingLevel;
	turns: number;
	tool_calls: number;
	summary: string;
	aborted_reason?: string;
}

export type SubagentWorkerRunner = (
	input: SubagentWorkerInput,
	signal?: AbortSignal,
) => Promise<SubagentWorkerResult>;

// These revision-bound proposals edit the timeline. The production CLI imports sources, writes scripts,
// applies frames and schedules work against the same project.
const EDITS = [
	"document.set_name",
	"track.add",
	"track.set",
	"track.set_layer",
	"track.set_main",
	"segment.insert",
	"segment.move",
	"segment.split",
	"segment.trim",
	"segment.delete",
	"segment.set_disabled",
	"segment.set_audio",
	"segment.set_transform",
	"segment.set_speed",
	"text.set_content",
	"guide.add",
	"guide.set",
	"guide.delete",
	"guide.clear",
	"grid.set",
] as const;

const INSERT_FIELDS = [
	"asset_id",
	"at_us",
	"to",
	"duration_us",
	"id",
	"new_track_id",
] as const;
const Revision = Type.Integer({ minimum: 0 });
const Commands = Type.Array(
	Type.Object(
		{
			type: Type.Union(EDITS.map((name) => Type.Literal(name))),
			params: Type.Record(Type.String(), Type.Unknown()),
		},
		{ additionalProperties: false },
	),
	{ minItems: 1, maxItems: MAX_COMMANDS },
);

type JsonObject = { readonly [key: string]: Json };
const isJsonObject = (value: unknown): value is JsonObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Read a validated `review/.../*.png` contact sheet inside `projectDir` without following symlinks. */
export function readFramesSheetImage(
	projectDir: string,
	result: Json,
): { type: "image"; data: string; mimeType: "image/png" } | undefined {
	if (!isJsonObject(result) || result.ok !== true) return;
	const job = isJsonObject(result.job) ? result.job : undefined;
	const jobResult = isJsonObject(job?.result) ? job.result : undefined;
	const rawSheet =
		typeof result.sheet === "string"
			? result.sheet
			: typeof jobResult?.sheet === "string"
				? jobResult.sheet
				: undefined;
	if (
		!rawSheet ||
		!/^review\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.png$/.test(rawSheet) ||
		rawSheet.includes("..")
	)
		return;
	try {
		let file = realpathSync(projectDir);
		for (const part of rawSheet.split("/")) {
			file = join(file, part);
			if (lstatSync(file).isSymbolicLink()) return;
		}
		const fd = openSync(
			file,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const stat = fstatSync(fd);
			if (
				!stat.isFile() ||
				stat.size <= PNG_SIGNATURE.length ||
				stat.size > MAX_FRAMES_SHEET_BYTES
			)
				return;
			const bytes = readFileSync(fd);
			if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE))
				return;
			return {
				type: "image",
				data: bytes.toString("base64"),
				mimeType: "image/png",
			};
		} finally {
			closeSync(fd);
		}
	} catch {
		return undefined;
	}
}

const clipped = (value: string) => value.slice(0, 160);
const offsetOf = (value: number | undefined) =>
	Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : 0;
const pageInfo = (offset: number, count: number) => ({
	total: count,
	next_offset: offset + PAGE_SIZE < count ? offset + PAGE_SIZE : null,
});

function timeline(
	doc: VideoDocument,
	offset: number,
	trackId?: string,
	trackOffset = 0,
): Json {
	const tracks = trackId
		? doc.tracks.filter((track) => track.id === trackId)
		: doc.tracks;
	if (trackId && tracks.length === 0)
		throw new ToolFailure(
			"not_found",
			"That track is absent. Inspect the timeline again.",
		);
	const assets = new Map(doc.assets.map((asset) => [asset.id, asset]));
	const segments = [];
	let total = 0;
	for (const track of tracks) {
		for (const segment of track.segments) {
			if (total++ < offset || segments.length === PAGE_SIZE) continue;
			const text = assets.get(segment.asset_id)?.props.text;
			segments.push({
				id: segment.id,
				track_id: track.id,
				asset_id: segment.asset_id,
				kind: segment.kind,
				at_us: segment.at_us,
				duration_us: segment.duration_us,
				source: segment.source ? { ...segment.source } : null,
				disabled: segment.disabled === true,
				...(segment.kind === "text" && typeof text === "string"
					? { text: clipped(text) }
					: {}),
			});
		}
	}
	return {
		tracks: tracks.slice(trackOffset, trackOffset + PAGE_SIZE).map((track) => ({
			id: track.id,
			name: clipped(track.name),
			type: track.type,
			hidden: track.hidden,
			muted: track.muted,
			locked: track.locked,
			segments: track.segments.length,
		})),
		track_count: tracks.length,
		next_track_offset: pageInfo(trackOffset, tracks.length).next_offset,
		segments,
		...pageInfo(offset, total),
	};
}

function checkedCommands(input: Static<typeof Commands>): Command[] {
	if (
		!Array.isArray(input) ||
		input.length === 0 ||
		input.length > MAX_COMMANDS
	)
		throw new ToolFailure(
			"bad_batch",
			`Supply between 1 and ${MAX_COMMANDS} commands.`,
		);
	const serial = JSON.stringify(input);
	if (Buffer.byteLength(serial) > MAX_BATCH_BYTES)
		throw new ToolFailure("bad_batch", "The command batch is too large.");
	const copy = JSON.parse(serial) as Command[];
	for (const [index, command] of copy.entries()) {
		if (!command || !EDITS.some((name) => command.type === name))
			throw new ToolFailure(
				"command_not_allowed",
				"Use a command listed by project_inspect.",
			);
		const params = command.params;
		if (!params || typeof params !== "object" || Array.isArray(params))
			throw new ToolFailure(
				"bad_params",
				"Supply one params object per command.",
			);
		if (
			command.type === "segment.insert" &&
			(typeof params.asset_id !== "string" ||
				Object.keys(params).some(
					(key) => !INSERT_FIELDS.some((allowed) => allowed === key),
				))
		)
			throw new ToolFailure(
				"command_not_allowed",
				"Insert only an existing asset using asset_id and fields listed by project_inspect.",
			);
		const generated: Record<string, string> = {};
		const fill = (key: string, prefix: string) => {
			if (params[key] === undefined) generated[key] = newId(prefix);
		};
		if (command.type === "track.add") fill("id", "trk");
		if (command.type === "guide.add") fill("id", "guide");
		if (command.type === "segment.split") fill("new_id", "seg");
		if (command.type === "segment.insert") {
			fill("id", "seg");
			fill("new_track_id", "trk");
		}
		if (command.type === "segment.move" && params.to_new_track === true)
			fill("new_track_id", "trk");
		copy[index] = { type: command.type, params: { ...params, ...generated } };
	}
	return copy;
}

function batchResult(result: ApplyResult) {
	return {
		ok: result.ok,
		changed_count: result.changed_ids.length,
		changes: result.changed_ids.slice(0, PAGE_SIZE).map((id) => ({
			id,
			change: result.changes[id] ?? null,
		})),
		errors: result.errors.slice(0, PAGE_SIZE).map((error) => ({
			index: error.index,
			code: error.code,
			path: error.path.slice(0, 200),
			message: clipped(error.message),
		})),
	};
}

// Bind discovery to the guide capability granted for this turn, including for remote callers.
const skillRoots = new WeakMap<ToolDefinition, string>();
export function skillCatalog(tools: readonly ToolDefinition[], text = "") {
	const guide = tools.find((t) => t.name === "fishcut_guide");
	const root = guide && skillRoots.get(guide);
	if (!root) return;
	const skills = readSkills(root).skills.map(({ name, description }) => ({
		name,
		description,
	}));
	if (!skills.length) return;
	const enabled = new Set(skills.map((s) => s.name));
	const selected = new Map<string, string>();
	let total = 0;
	// Match a whole mention, never an email address or a prefix of another name.
	for (const match of text.matchAll(
		/(?:^|[\s([{])@([\p{L}\p{N}-]+)(?=$|[\s)\]},.!?:;，。！？])/gu,
	)) {
		const name = match[1]?.normalize("NFKC");
		if (!name || !enabled.has(name) || selected.has(name)) continue;
		let content: string;
		try {
			content = readSkillFile(root, name);
		} catch {
			throw apiError(
				422,
				"skill_unavailable",
				"선택한 스킬을 읽을 수 없습니다. 설치 상태를 확인해 주세요.",
			);
		}
		total += Buffer.byteLength(content);
		if (total > maxBytes)
			throw apiError(
				400,
				"skill_context_too_large",
				"선택한 스킬 본문의 합이 256 KiB를 넘습니다. 스킬을 나눠서 요청해 주세요.",
			);
		selected.set(name, content);
	}
	const selectedEntries = [...selected].map(([name, content]) => ({
		name,
		content,
	}));
	return {
		enabled,
		selected: [...selected.keys()],
		context: JSON.stringify({
			skills,
			selected: selectedEntries,
		}),
		selectedContext: JSON.stringify({
			selected: selectedEntries,
		}),
	};
}
function guideTool(
	dataDir?: string,
	checkOpen?: (signal?: AbortSignal) => void,
): ToolDefinition {
	const guide: ToolDefinition = tool(
		"fishcut_guide",
		"Read Fishcut production guidance",
		"Read the bundled Fishcut skill, production workflow and source references. Omit arguments for the workflow and topic index. Follow links with path and read later pages with page. For a local skill, set skill to its name. Omit path for SKILL.md or give a relative text reference.",
		{
			skill: Type.Optional(Type.String({ maxLength: 64 })),
			topic: Type.Optional(Type.String({ maxLength: 96 })),
			path: Type.Optional(Type.String({ maxLength: 220 })),
			page: Type.Optional(Type.Integer({ minimum: 1 })),
		},
		(input, signal): Json => {
			checkOpen?.(signal);
			try {
				if (input.skill !== undefined) {
					if (!dataDir) throw new Error("skills are not available here");
					if (input.topic !== undefined)
						throw new Error("a skill and a topic cannot be read together");
					if (!readSkills(dataDir).skills.some((s) => s.name === input.skill))
						throw new Error("no such skill in the list");
					const path = input.path ?? "SKILL.md";
					const parts = paginateGuide(
						readSkillFile(dataDir, input.skill, path),
					);
					const page = input.page ?? 1;
					const content = parts[page - 1];
					if (content === undefined || !Number.isSafeInteger(page))
						throw new Error(`page must be between 1 and ${parts.length}`);
					return {
						ok: true,
						skill: input.skill,
						path,
						page,
						pages: parts.length,
						content,
					};
				}
				const guide = readProductionGuide(input);
				return {
					ok: true,
					...guide,
					topics: listProductionGuides().map((g) => g.topic),
				};
			} catch (error) {
				throw new ToolFailure(
					"guide_unavailable",
					`The guide could not be read (${causeText(error)}). ${
						input.skill !== undefined
							? "Use a listed skill, a supported relative text path and a valid page."
							: "Use a topic or path in the guide index and a page inside the returned range."
					}`,
				);
			}
		},
		{ executionMode: "parallel" },
	);
	if (dataDir) skillRoots.set(guide, dataDir);
	return guide;
}

export function makeSubagentReviewTool(
	runReview: SubagentReviewRunner,
	checkOpen?: (signal?: AbortSignal) => void,
): ToolDefinition {
	return tool(
		"subagent_review",
		"Run isolated subagent review",
		"Run a fresh, isolated review session with no tools and no prior planning history, given only review instructions (prompt) and the text to evaluate (content). Useful for independent listener or script quality checks.",
		{
			prompt: Type.String({
				minLength: 1,
				maxLength: MAX_SUBAGENT_REVIEW_BYTES,
			}),
			content: Type.String({
				minLength: 1,
				maxLength: MAX_SUBAGENT_REVIEW_BYTES,
			}),
		},
		async ({ prompt, content }, signal) => {
			checkOpen?.(signal);
			const totalBytes =
				Buffer.byteLength(prompt, "utf8") + Buffer.byteLength(content, "utf8");
			if (totalBytes > MAX_SUBAGENT_REVIEW_BYTES)
				throw new ToolFailure(
					"review_input_too_large",
					`Combined prompt and content must be at most ${MAX_SUBAGENT_REVIEW_BYTES} bytes.`,
				);
			const review = await runReview({ prompt, content }, signal);
			return { ok: true, review };
		},
		{ executionMode: "parallel" },
	);
}

const ThinkingLevelSchema = Type.Union(
	PI_THINKING_LEVELS.map((level) => Type.Literal(level)),
);

export const BASH_BACKGROUND_DESCRIPTION =
	"Start a long-running local shell command (such as a render, build, download, or local preview server) in the background. Returns a task ID and log path immediately. Use bash_status to inspect progress or wait briefly, and bash_stop to terminate it. Unless the user chose otherwise, background commands run in a dedicated sandbox with the same rules as bash (writes only in the project and $TMPDIR, no network or Fishcut daemon, and cleaned up when the task finishes or is stopped). Only when a command must leave the sandbox or run in a folder outside the project, set outside_sandbox to true with a short reason; the user sees the command and decides.";

export const BASH_BACKGROUND_PARAMETERS = {
	command: Type.String({ minLength: 1, maxLength: 32768 }),
	cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
	timeout_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 7200 })),
	outside_sandbox: Type.Optional(
		Type.Boolean({
			description:
				"Ask the user to run this background command outside the sandbox. Default: false",
		}),
	),
	reason: Type.Optional(
		Type.String({
			description:
				"With outside_sandbox: why, in one short sentence in the user's language",
		}),
	),
};

export function makeBackgroundShellTools(
	manager: BackgroundShellManager,
	scopeId: string,
	_defaultCwd: string,
	checkOpen?: (signal?: AbortSignal) => void,
): ToolDefinition[] {
	return [
		tool(
			"bash_background",
			"Start background shell command",
			BASH_BACKGROUND_DESCRIPTION,
			BASH_BACKGROUND_PARAMETERS,
			(_input, signal) => {
				checkOpen?.(signal);
				// In every local Pi session, `fishcut-permissions` (agent-gate.ts) overrides this tool with the gated
				// implementation. Fail closed if anything invokes it without an active TurnGate.
				throw new ToolFailure(
					"permission_gate_required",
					"Background shell commands require an active permission gate.",
				);
			},
			{ executionMode: "sequential" },
		),
		tool(
			"bash_status",
			"Check background shell command",
			"Check the status and recent output tail of one background shell task by id, or list all tracked background tasks when id is omitted. Optionally wait up to 60 seconds for a running task to finish.",
			{
				id: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
				tail_lines: Type.Optional(Type.Integer({ minimum: 1, maximum: 400 })),
				wait_seconds: Type.Optional(Type.Number({ minimum: 0, maximum: 60 })),
			},
			async (input, signal) => {
				checkOpen?.(signal);
				try {
					const status = await manager.status(scopeId, input, signal);
					return { ok: true, ...(status as unknown as Record<string, Json>) };
				} catch (error) {
					throw new ToolFailure("background_shell_not_found", causeText(error));
				}
			},
			{ executionMode: "parallel" },
		),
		tool(
			"bash_stop",
			"Stop background shell command",
			"Terminate a running background shell task and its child process group by id, returning its final status and output tail.",
			{
				id: Type.String({ minLength: 1, maxLength: 64 }),
			},
			async ({ id }, signal) => {
				checkOpen?.(signal);
				try {
					const task = await manager.stop(scopeId, id);
					return { ok: true, task: task as unknown as Json };
				} catch (error) {
					throw new ToolFailure("background_shell_not_found", causeText(error));
				}
			},
			{ executionMode: "sequential" },
		),
	];
}

export function makeSubagentRunTool(
	runWorker: SubagentWorkerRunner,
	checkOpen?: (signal?: AbortSignal) => void,
): ToolDefinition {
	return tool(
		"subagent_run",
		"Run delegated subagent worker",
		"Delegate an independent research, inspection, or coding/rendering subtask to an isolated local subagent with its own context window. Call multiple subagent_run tools in the same turn to run independent workers in parallel. Use mode='readonly' (read, grep, find, ls) for research/analysis or mode='coding' (bash, read, write, edit, grep, find, ls) for implementation/rendering.",
		{
			task: Type.String({ minLength: 1, maxLength: MAX_SUBAGENT_TASK_BYTES }),
			role: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
			mode: Type.Optional(
				Type.Union([Type.Literal("readonly"), Type.Literal("coding")]),
			),
			model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
			thinking_level: Type.Optional(ThinkingLevelSchema),
			cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
			max_turns: Type.Optional(Type.Integer({ minimum: 1, maximum: 40 })),
			timeout_seconds: Type.Optional(
				Type.Integer({ minimum: 10, maximum: 900 }),
			),
		},
		async (input, signal) => {
			checkOpen?.(signal);
			if (Buffer.byteLength(input.task, "utf8") > MAX_SUBAGENT_TASK_BYTES) {
				throw new ToolFailure(
					"subagent_task_too_large",
					`Task must be at most ${MAX_SUBAGENT_TASK_BYTES} bytes.`,
				);
			}
			const result = await runWorker(
				{
					task: input.task,
					role: input.role,
					mode: input.mode,
					model: input.model,
					thinking_level: input.thinking_level as PiThinkingLevel | undefined,
					cwd: input.cwd,
					max_turns: input.max_turns,
					timeout_seconds: input.timeout_seconds,
				},
				signal,
			);
			return { ok: true, ...(result as unknown as Record<string, Json>) };
		},
		{ executionMode: "parallel" },
	);
}

/** What was attached to a request and is in the project it made, by the IDs the request names. */
export interface AttachedFiles {
	attachments?: { asset_id: string; name: string; kind: string }[];
	/** Names of the files that could not go in. */
	attachments_failed?: string[];
}

export function makeProjectCreateTool(
	create: (name?: string) => string,
	/** Shared with the workspace's `fishcut_cli`, which can make a 새 판: one new project a turn (#2725). */
	newProject: NewProject = oneNewProject(),
	/** Puts the photos and videos of the request into the project just made. */
	attach: () => Promise<AttachedFiles> = async () => ({}),
): ToolDefinition {
	return tool(
		"project_create",
		"Create a Fishcut project",
		"Create one new empty project in the default folder when the user's request needs one (making or editing a video), not to answer a question or plan. It does not copy a video that exists. Omit name to use the default name. Photos and videos attached to the request become its assets, under the asset IDs the request names. After it succeeds, the same request continues automatically in the new project with the project tools; do not claim to have edited it in this conversation.",
		{
			name: Type.Optional(
				Type.String({ minLength: 1, maxLength: 128, pattern: "^[^/\\\\]+$" }),
			),
		},
		async ({ name }) => {
			if (!newProject.claim())
				throw new ToolFailure(
					"already_attempted",
					"A project creation was already attempted this turn.",
				);
			const project_id = create(name?.trim() || undefined);
			return { ok: true, project_id, ...(await attach()) };
		},
	);
}

const Argv = Type.Array(Type.String({ maxLength: 32768 }), { maxItems: 64 });

/** `fishcut_cli` of the start window's conversation: the commands that need no open project (#2685). */
export function makeWorkspaceCliTool(
	socketPath: string,
	newProject?: NewProject,
): ToolDefinition {
	return tool(
		"fishcut_cli",
		"Run the Fishcut production CLI",
		"Run this installation's Fishcut CLI. No project is open in this conversation, so only the commands that need none run. Pass separate arguments in argv; an empty argv lists them.",
		{ argv: Argv },
		async ({ argv }, signal) =>
			await runWorkspaceCli(socketPath, argv, signal, newProject),
	);
}

export function workspacePiTools(
	dataDir: string | undefined,
	extraTools: readonly ToolDefinition[] = [],
): ToolDefinition[] {
	return [guideTool(dataDir), ...extraTools];
}

export interface LocalPiToolExtras {
	backgroundShells?: BackgroundShellManager;
	runSubagent?: SubagentWorkerRunner;
}

/** One set of tools and proposal state for one open project session. */
export function fishcutPiTools(
	project: Project,
	isOpen: () => boolean = () => true,
	socketPath?: string,
	confirmPaid?: (
		request: ProductionApprovalRequest,
		signal?: AbortSignal,
	) => Promise<boolean>,
	dataDir?: string,
	onThisComputer = false,
	runReview?: SubagentReviewRunner,
	readsChannelNumbers?: () => boolean,
	/** The one new project of the turn that runs now: the tools are kept across turns (#2725). */
	newProject?: () => NewProject | undefined,
	/** Whether this folder is a 새 판 not posted yet, asked each time: a publish ends while the tools live (#2778). */
	unpostedEdition?: () => boolean,
	localExtras?: LocalPiToolExtras,
	stageAsks?: StageAsks,
	/** `create --lang` where the rest of this computer is not given: a device the Mac allowed (#2614). */
	languageVersions = onThisComputer,
): ToolDefinition[] {
	let proposal:
		| { id: string; revision: number; commands: Command[]; label: string }
		| undefined;
	const ownedEntries = new WeakSet<object>();

	function checkOpen(signal?: AbortSignal) {
		signal?.throwIfAborted();
		if (!isOpen())
			throw new ToolFailure("project_closed", "This project is closed.");
	}

	function checkRevision(revision: number, signal?: AbortSignal) {
		checkOpen(signal);
		if (project.history.busy)
			throw new ToolFailure(
				"history_busy",
				"Finish the current edit gesture or transaction, then retry.",
			);
		if (project.revision !== revision)
			throw new ToolFailure(
				"revision_changed",
				`This project is at revision ${project.revision}. Inspect it and make a new proposal.`,
			);
	}

	const inspect = () => {
		const doc = project.doc;
		return {
			name: clipped(doc.name),
			id: project.id,
			revision: project.revision,
			duration_us: documentDuration(doc),
			canvas: { ...doc.canvas },
			asset_count: doc.assets.length,
			track_count: doc.tracks.length,
			// no 새 판 is made of one that was not posted yet (#2725): the conversation changes that one (#2778)
			...(unpostedEdition?.() ? { new_edition: true } : {}),
			...(doc.guides || doc.grid
				? { guides: guidesReport(doc) as unknown as Json }
				: {}),
		};
	};

	/** The project's answer to a batch of Pi's; a dry run unless told otherwise. */
	const edit = (commands: Command[], label: string, dryRun = true) =>
		project.apply({ commands, actor: "ai", label, ...truthy({ dryRun }) });

	function mutate<T>(run: () => T): T | Promise<T> {
		const write = () => project.withDraftWrite(undefined, run).value;
		return project.isDraft
			? project.draftTurn(true, async () => write())
			: write();
	}

	const revisionBatch = { revision: Revision, commands: Commands };
	return [
		guideTool(dataDir, checkOpen),
		...(socketPath
			? [
					tool(
						"fishcut_cli",
						"Run the Fishcut production CLI",
						"Run this installation's Fishcut CLI in the active project. Pass separate arguments in argv. Use an empty argv for the supported production commands, options and examples. Search and import stock or GIPHY media, generate image or video assets from a configured model, write production drafts and verify jobs. Place the returned asset_id with command_propose then command_apply.",
						{
							argv: Argv,
							stdin: Type.Optional(Type.String({ maxLength: 65536 })),
						},
						async ({ argv, stdin }, signal) => {
							checkOpen(signal);
							const result = await runProductionCli(
								project,
								socketPath,
								argv,
								signal,
								stdin,
								confirmPaid,
								onThisComputer,
								readsChannelNumbers,
								newProject?.(),
								stageAsks,
								languageVersions,
							);
							const sheet =
								argv[0] === "frames" || argv[0] === "job-status"
									? readFramesSheetImage(project.dir, result)
									: undefined;
							return sheet ? new WithPictures(result, [sheet]) : result;
						},
					),
					...referenceTools(project, checkOpen, (argv, signal) =>
						runProductionCli(project, socketPath, argv, signal),
					),
				]
			: []),
		...(runReview ? [makeSubagentReviewTool(runReview, checkOpen)] : []),
		...(onThisComputer && localExtras?.backgroundShells
			? makeBackgroundShellTools(
					localExtras.backgroundShells,
					project.id,
					project.dir,
					checkOpen,
				)
			: []),
		...(onThisComputer && localExtras?.runSubagent
			? [makeSubagentRunTool(localExtras.runSubagent, checkOpen)]
			: []),
		tool(
			"project_inspect",
			"Inspect project",
			"Read the open Fishcut project's revision, canvas, duration, and permitted edit command fields.",
			{},
			(_params, signal) => {
				checkOpen(signal);
				return {
					ok: true,
					...inspect(),
					commands: EDITS.map((type) => ({
						type,
						params:
							type === "segment.insert"
								? [...INSERT_FIELDS]
								: Object.keys(project.runner.registry.get(type)?.params ?? {}),
					})),
				};
			},
			{ executionMode: "parallel" },
		),
		tool(
			"media_search",
			"Search project media",
			"Find existing assets by name, ID, or kind within the open project. Results contain asset IDs, never file locations.",
			{
				query: Type.Optional(Type.String({ maxLength: 160 })),
				kind: Type.Optional(Type.String({ maxLength: 48 })),
				offset: Type.Optional(Type.Integer({ minimum: 0 })),
			},
			({ query, kind, offset }, signal) => {
				checkOpen(signal);
				const text = query?.trim().toLowerCase() ?? "";
				const assets = project.doc.assets.filter(
					(asset) =>
						(!kind || kind === asset.kind) &&
						(!text ||
							[asset.name ?? "", asset.id, asset.kind].some((value) =>
								value.toLowerCase().includes(text),
							)),
				);
				const from = offsetOf(offset);
				return {
					ok: true,
					revision: project.revision,
					assets: assets.slice(from, from + PAGE_SIZE).map((asset) => ({
						id: asset.id,
						name: clipped(asset.name ?? asset.id),
						kind: asset.kind,
						duration_us:
							typeof asset.props.duration_us === "number"
								? asset.props.duration_us
								: null,
					})),
					...pageInfo(from, assets.length),
				};
			},
			{ executionMode: "parallel" },
		),
		tool(
			"timeline_inspect",
			"Inspect timeline",
			"Read tracks and a page of segments, optionally scoped to a track ID. Times are integer microseconds.",
			{
				track_id: Type.Optional(Type.String({ maxLength: 128 })),
				offset: Type.Optional(Type.Integer({ minimum: 0 })),
				track_offset: Type.Optional(Type.Integer({ minimum: 0 })),
			},
			({ track_id, offset, track_offset }, signal) => {
				checkOpen(signal);
				return {
					ok: true,
					...inspect(),
					timeline: timeline(
						project.doc,
						offsetOf(offset),
						track_id,
						offsetOf(track_offset),
					),
				};
			},
			{ executionMode: "parallel" },
		),
		tool(
			"timeline_plan",
			"Plan timeline edit",
			"Preview a batch of edit commands against the given revision, including its projected timing and affected node IDs. Leaves the project unchanged.",
			revisionBatch,
			({ revision, commands }, signal) => {
				checkRevision(revision, signal);
				const result = edit(checkedCommands(commands), "Pi timeline plan");
				return {
					revision,
					...batchResult(result),
					...(result.ok
						? {
								duration_us: documentDuration(result.doc),
								timeline: timeline(result.doc, 0),
							}
						: {}),
				};
			},
			{ executionMode: "parallel" },
		),
		tool(
			"command_propose",
			"Propose project edit",
			"Validate one exact batch against the given revision and return a proposal ID for command_apply. Does not edit the project.",
			{
				...revisionBatch,
				label: Type.Optional(Type.String({ maxLength: 100 })),
			},
			({ revision, commands, label }, signal) => {
				checkRevision(revision, signal);
				const exact = checkedCommands(commands);
				const name = label?.trim().slice(0, 100) || "Pi 편집";
				const result = edit(exact, name);
				if (!result.ok) return { revision, ...batchResult(result) };
				proposal = {
					id: crypto.randomUUID(),
					revision,
					commands: exact,
					label: name,
				};
				return { revision, ...batchResult(result), proposal_id: proposal.id };
			},
		),
		tool(
			"command_apply",
			"Apply proposed edit",
			"Apply the exact last valid proposal in one undo entry. A reused proposal or a changed project revision is rejected.",
			{ proposal_id: Type.String({ maxLength: 64 }) },
			({ proposal_id }, signal) => {
				checkOpen(signal);
				return mutate(() => {
					const current = proposal;
					if (!current || current.id !== proposal_id)
						throw new ToolFailure(
							"proposal_not_found",
							"Propose the exact edit with command_propose first.",
						);
					checkRevision(current.revision, signal);
					const result = edit(current.commands, current.label, false);
					if (result.ok) {
						proposal = undefined;
						const entry = project.history.entries.at(-1);
						if (entry && result.entry?.id === entry.id) ownedEntries.add(entry);
					}
					return {
						revision: project.revision,
						...batchResult(result),
						entry_id: result.entry?.id ?? null,
					};
				});
			},
		),
		tool(
			"undo",
			"Undo session edit",
			"Undo the most recent history entry only if this Pi session made it and the revision matches.",
			{ revision: Revision },
			({ revision }, signal) => {
				checkOpen(signal);
				return mutate(() => {
					checkRevision(revision, signal);
					const entry = project.history.entries.at(-1);
					if (!entry || !ownedEntries.has(entry) || entry.group !== undefined)
						throw new ToolFailure(
							"undo_not_owned",
							"Only this session's latest edit can be undone.",
						);
					const undone = project.undo();
					return {
						ok: true,
						revision: project.revision,
						undone: undone.map((item) => item.id),
					};
				});
			},
		),
	];
}
