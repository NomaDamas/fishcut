import { rmSync } from "node:fs";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
	CLAUDE_CODE,
	isClaudeCodeModel,
	isPiAgentSteerMode,
	isPiThinkingLevel,
	PI_AGENT_MAX_MODEL_LENGTH,
	PI_AGENT_MAX_PROMPT_LENGTH,
	type PiAgentCatalog,
	type PiAgentState,
	type PiAgentSteerMode,
	type PiProjectActivity,
	type PiThinkingLevel,
} from "@fishcut/core/agent";
import { truthy } from "@fishcut/core/kernel";
import { projectName } from "@fishcut/core/protocol/project-folder";
import { PERIOD_DAYS } from "@fishcut/core/publishing/metrics-report";
import { hasLocalTools } from "./agent-permission.ts";
import {
	answerRequest,
	setConversationMode,
	withPermission,
} from "./agent-permission-routes.ts";
import { answerStage } from "./agent-stage-approval.ts";
import { refreshOpenedProjectFacts } from "./asset-facts.ts";
import { ApiError, apiError, safeDiagnostic } from "./errors.ts";
import { DEFAULT_CONVERSATION, validConversation } from "./pi-conversations.ts";
import { type NewProject, oneNewProject } from "./pi-production-cli.ts";
import {
	fishcutPiTools,
	makeBackgroundShellTools,
	makeProjectCreateTool,
	makeSubagentRunTool,
	makeWorkspaceCliTool,
	workspacePiTools,
} from "./pi-tools.ts";
import type { Project } from "./project.ts";
import { noBuiltinTools } from "./project-analysis.ts";
import { keepPromptFile, movePromptFiles } from "./prompt-files.ts";
import {
	type PickedPost,
	pickedOnScreen,
	unpostedEdition,
} from "./publishing/publishing.ts";
import { attachedId } from "./reference-browse.ts";
import { remoteForbidden } from "./remote-access.ts";
import type { RouteContext } from "./route-context.ts";
import { ok, parseBody } from "./route-io.ts";
import type { TailnetGrant } from "./tailnet-devices.ts";
import { makeProposedTemplate } from "./template-make.ts";
import { PROPOSAL_ENTRY, templateProposeTool } from "./template-proposal.ts";

type AgentContext = Pick<
	RouteContext,
	| "projects"
	| "agent"
	| "productionApprovals"
	| "socketPath"
	| "analysis"
	| "publishing"
	| "jobs"
>;

const MAX_AGENT_BODY_BYTES = 64 * 1024;
/**
 * Where a prompt comes from, as far as its tools go: a window on this computer (the 3D stage, a new project, background
 * shells and worker subagents), that window in a project that analyses (the same without the last two, #2541), another
 * caller here (a proxy can use a local Host without being a window), a tailnet device the Mac allowed (a new project, as
 * in the conversation without one), or anything else.
 */
type Caller = "window" | "analysis" | "local" | "device" | "other";
// Never reuse tools with stronger permissions for another caller on this project, nor in one marked an analysis since.
const piTools: Record<
	Caller,
	WeakMap<Project, ReturnType<typeof fishcutPiTools>>
> = {
	window: new WeakMap(),
	analysis: new WeakMap(),
	local: new WeakMap(),
	device: new WeakMap(),
	other: new WeakMap(),
};
// The one new project of the turn a project's conversation runs now (#2725). Its tools are kept across turns.
const turnNewProject = new WeakMap<Project, NewProject>();
/**
 * What a caller elsewhere can pick from: this computer's Claude Code answers only here (#2826). A model of it that is
 * the default or the conversation's own stays named, so that the screen can say why nothing is sent.
 */
export const modelsElsewhere = <T extends PiAgentCatalog>(catalog: T): T => {
	const { [CLAUDE_CODE]: _here, ...providers } = catalog.providers ?? {};
	return {
		...catalog,
		models: catalog.models.filter(({ id }) => !isClaudeCodeModel(id)),
		...(catalog.providers ? { providers } : {}),
	};
};
/** Journal rows are shared across callers. Only this Mac may see which installed skills were read. */
const elsewhere = (agent: PiAgentState): PiAgentState => ({
	...modelsElsewhere(agent),
	messages: agent.messages.map(
		({ skills_read: _private, ...message }) => message,
	),
});
const agentResponse = (
	agent: PiAgentState,
	pendingApproval?: PiAgentState["pending_approval"],
) =>
	Response.json(
		{
			ok: true,
			agent: pendingApproval
				? { ...agent, pending_approval: pendingApproval }
				: agent,
		},
		{ headers: { "cache-control": "no-store" } },
	);

async function readAgentPrompt(req: Request) {
	const body = await parseBody(req, MAX_AGENT_BODY_BYTES);
	if (
		typeof body.text !== "string" ||
		body.text.trim() === "" ||
		body.text.length > PI_AGENT_MAX_PROMPT_LENGTH
	)
		throw apiError(
			400,
			"bad_params",
			`"text" must contain a prompt of at most ${PI_AGENT_MAX_PROMPT_LENGTH} characters`,
		);
	if (
		body.model !== undefined &&
		body.model !== null &&
		(typeof body.model !== "string" ||
			body.model.trim() === "" ||
			body.model.length > PI_AGENT_MAX_MODEL_LENGTH)
	)
		throw apiError(400, "bad_params", '"model" must contain a model ID');
	if (
		body.thinking_level !== undefined &&
		body.thinking_level !== null &&
		!isPiThinkingLevel(body.thinking_level)
	)
		throw apiError(
			400,
			"bad_params",
			'"thinking_level" must be a valid thinking level or null',
		);
	if (
		body.post !== undefined &&
		(typeof body.post !== "string" || !body.post.trim())
	)
		throw apiError(
			400,
			"bad_params",
			'"post" must be a post\'s address or its id (platform:videoId)',
		);
	// the range the 지표 screen shows that post with; 모든 채널 and 전체 are not sent
	if (
		body.channel !== undefined &&
		(typeof body.channel !== "string" || !body.channel.trim())
	)
		throw apiError(400, "bad_params", '"channel" must be a channel\'s id');
	if (
		body.days !== undefined &&
		!PERIOD_DAYS.some((days) => days === body.days)
	)
		throw apiError(400, "bad_params", '"days" must be 7, 28 or 90');
	if (
		body.post === undefined &&
		(body.channel !== undefined || body.days !== undefined)
	)
		throw apiError(400, "bad_params", '"channel" and "days" go with "post"');
	if (
		body.reference !== undefined &&
		(typeof body.reference !== "string" || !body.reference.trim())
	)
		throw apiError(
			400,
			"bad_params",
			'"reference" must be the id of a post of discover browse',
		);
	if (body.reference !== undefined && body.post !== undefined)
		throw apiError(400, "bad_params", 'a prompt takes "post" or "reference"');
	const pick: PickedPost | undefined =
		body.post === undefined
			? undefined
			: {
					post: body.post as string,
					...(body.channel === undefined
						? {}
						: { channel: body.channel as string }),
					...(body.days === undefined ? {} : { days: body.days as number }),
				};
	return {
		text: body.text,
		...(pick === undefined ? {} : { pick }),
		...(body.reference === undefined
			? {}
			: { reference: body.reference as string }),
		...(body.model === undefined ? {} : { model: body.model }),
		...(body.thinking_level === undefined
			? {}
			: { thinking_level: body.thinking_level as PiThinkingLevel | null }),
		// a caller with no one to ask: a question of the turn is declined at once (agent-gate.ts)
		unattended: body.unattended === true,
	};
}

async function readAgentSteer(req: Request): Promise<{
	text: string;
	mode?: PiAgentSteerMode;
}> {
	const body = await parseBody(req, MAX_AGENT_BODY_BYTES);
	if (
		typeof body.text !== "string" ||
		body.text.trim() === "" ||
		body.text.length > PI_AGENT_MAX_PROMPT_LENGTH
	)
		throw apiError(
			400,
			"bad_params",
			`"text" must contain a prompt of at most ${PI_AGENT_MAX_PROMPT_LENGTH} characters`,
		);
	if (body.mode !== undefined && !isPiAgentSteerMode(body.mode))
		throw apiError(400, "bad_params", '"mode" must be "steer" or "follow_up"');
	return {
		text: body.text,
		...(body.mode === undefined ? {} : { mode: body.mode }),
	};
}

/**
 * The Pi tools of one open project for the caller's grant: `skillDataDir` is set for a caller on this computer,
 * `onThisComputer` (the 3D stage, a 새 판) only for a window on it, and `languageVersions` for that window and an allowed
 * device (see `Caller`). A prompt in the project and the turn that continues a workspace request in a project it just created
 * both take their tools from here, so the stage and approval gates are the same for both. An 분석 프로젝트 gets
 * `template_propose` too (#2542).
 */
function projectAgentTools(
	ctx: AgentContext,
	project: Project,
	skillDataDir: string | undefined,
	onThisComputer: boolean,
	languageVersions: boolean,
): readonly ToolDefinition[] {
	const isOpen = () => ctx.projects.list().includes(project);
	const localAutonomy = hasLocalTools(
		projectSession(ctx, project, onThisComputer),
	);
	const caller: Caller = localAutonomy
		? "window"
		: onThisComputer
			? "analysis"
			: skillDataDir
				? "local"
				: languageVersions
					? "device"
					: "other";
	let tools = piTools[caller].get(project);
	if (!tools) {
		tools = fishcutPiTools(
			project,
			isOpen,
			ctx.socketPath,
			(request, signal) =>
				ctx.productionApprovals.request(project.id, request, signal),
			skillDataDir,
			onThisComputer,
			(input, signal) =>
				ctx.agent().runIsolatedReview(project.id, input, signal),
			// a stranger's video is read there: its conversation does not read this person's channel numbers (#2685)
			() => !noBuiltinTools(ctx.analysis, project.id),
			() => turnNewProject.get(project),
			() => unpostedEdition(ctx.publishing.store, project.dir),
			localAutonomy
				? {
						backgroundShells: ctx.agent().backgroundShells,
						runSubagent: (input, signal) =>
							ctx
								.agent()
								.runWorkerSubagent(project.id, input, project.dir, signal),
					}
				: undefined,
			// the turn is asked each time: these tools stay for every turn of the project
			{
				person: () => ctx.agent().permissions.person(project.id),
				save: () => project.savePending(),
				ask: (...request) =>
					ctx.agent().permissions.stages.ask(project.id, ...request),
			},
			languageVersions,
		);
		piTools[caller].set(project, tools);
	}
	if (!ctx.analysis.of(project.id)) return tools;
	return [
		...tools,
		templateProposeTool(project, ctx.jobs.dataDir, isOpen, (proposal) =>
			ctx.agent().note(project.id, PROPOSAL_ENTRY, proposal),
		),
	];
}

/**
 * The Pi session a project's conversation runs in. Where `noBuiltinTools` says so it is the session #2565 keeps for
 * remote callers (no built-in tools, skill files or context files, cwd "/"); the Fishcut tools stay the caller's. That
 * session has no permission mode either (#2572). This computer's Claude Code may answer there too (#2826).
 */
function projectSession(
	ctx: Pick<RouteContext, "analysis" | "projects" | "socketPath">,
	project: Project,
	onThisComputer: boolean,
) {
	return {
		onThisComputer: onThisComputer && !noBuiltinTools(ctx.analysis, project.id),
		claudeCode: onThisComputer,
		cwd: project.dir,
		socketPath: ctx.socketPath,
		usable: () => ctx.projects.list().includes(project),
	};
}

/**
 * The turn that carries a request on in the project its turn made (#2241, #2725), with the tools the same caller's
 * prompt in that project gets. `made` is the project the turn made, once it has.
 */
function continuationIn(
	ctx: AgentContext,
	made: () => Project | undefined,
	skillDataDir: string | undefined,
	onThisComputer: boolean,
	languageVersions: boolean,
	/** Nobody can answer a permission request of the turn that made it, so nobody can answer one here either. */
	unattended: boolean,
) {
	return (id: string) => {
		const project = made();
		if (!project || project.id !== id || !ctx.projects.list().includes(project))
			return undefined;
		// one new project a request: the turn that carries it on makes no 새 판 of the one it works in
		const taken = oneNewProject();
		taken.claim();
		turnNewProject.set(project, taken);
		return {
			tools: projectAgentTools(
				ctx,
				project,
				skillDataDir,
				onThisComputer,
				languageVersions,
			),
			...projectSession(ctx, project, onThisComputer),
			unattended,
		};
	};
}

export async function projectAgentRoute(
	req: Request,
	ctx: AgentContext,
	project: Project,
	action: string,
	checkAccess: () => void = () => {},
	access?: AbortSignal,
	skillDataDir?: string,
	onThisComputer = false,
	languageVersions = onThisComputer,
	/** A page asked, not the terminal chat (`fromPage`). */
	byPerson = false,
): Promise<Response> {
	const at = (method: string, ...parts: string[]) =>
		req.method === method && action === parts.join("/");
	const reply = (
		agent: PiAgentState,
		pending?: PiAgentState["pending_approval"],
	) => {
		const told = skillDataDir ? agent : elsewhere(agent);
		if (!onThisComputer) return agentResponse(told, pending);
		return agentResponse(
			withPermission(ctx.agent(), project.id, told, {
				paid: pending,
				settable: hasLocalTools(projectSession(ctx, project, true)),
			}),
		);
	};
	const url = new URL(req.url);
	checkAccess();
	const conversation =
		url.searchParams.get("conversation") ?? DEFAULT_CONVERSATION;
	if (!validConversation(conversation))
		throw apiError(400, "bad_params", "대화 ID를 확인해 주세요.");
	if (at("GET", "agent", "conversations"))
		return Response.json(
			{
				ok: true,
				conversations: await ctx.agent().conversations(project.id),
			},
			{ headers: { "cache-control": "no-store" } },
		);
	if (at("POST", "agent", "conversations"))
		return reply(await ctx.agent().newConversation(project.id));
	const pending = () =>
		ctx.agent().ownsTurn(project.id, conversation)
			? ctx.productionApprovals.pending(project.id)
			: undefined;
	if (at("GET", "agent"))
		return reply(await ctx.agent().state(project.id, conversation), pending());
	if (at("POST", "agent", "prompt")) {
		const prompt = await readAgentPrompt(req);
		// a video's conversation is about its own video: a picked post goes to the start window's (#2793)
		if (prompt.pick !== undefined || prompt.reference !== undefined)
			throw apiError(
				400,
				"bad_params",
				'"post" and "reference" go to the conversation without a project',
			);
		checkAccess();
		if (!ctx.projects.list().includes(project))
			throw apiError(404, "project_not_open", "the project is no longer open");
		const tools = projectAgentTools(
			ctx,
			project,
			skillDataDir,
			onThisComputer,
			languageVersions,
		);
		let edition: Project | undefined;
		// a 새 판 asked for in the app stands first on the home screen, as a project the person opened does (#2656)
		const newProject = oneNewProject((id) => {
			edition = ctx.projects.get(id);
			if (byPerson) ctx.projects.openedInApp(edition);
		});
		// a turn that is running keeps its own: this prompt is refused as busy
		if (!ctx.agent().isRunning(project.id))
			turnNewProject.set(project, newProject);
		const agent = await ctx.agent().prompt(
			project.id,
			prompt,
			tools,
			conversation,
			access,
			// this conversation stays on its video; the request goes on in the 새 판 it made (#2725)
			continuationIn(
				ctx,
				() => edition,
				skillDataDir,
				onThisComputer,
				languageVersions,
				prompt.unattended,
			),
			{
				...projectSession(ctx, project, onThisComputer),
				unattended: prompt.unattended,
			},
		);
		return reply(agent, pending());
	}
	if (at("PUT", "agent", "permission-mode")) {
		if (!onThisComputer) throw remoteForbidden("permission mode");
		if (!hasLocalTools(projectSession(ctx, project, true)))
			throw apiError(
				409,
				"no_permission_mode",
				"분석 프로젝트의 대화에는 권한 모드가 없습니다.",
			);
		await setConversationMode(req, ctx.agent(), {
			id: project.id,
			conversation,
		});
		return reply(await ctx.agent().state(project.id, conversation), pending());
	}
	if (at("POST", "agent", "steer")) {
		// The turn may hold the file and shell tools of this computer: whoever steers it uses them.
		if (!onThisComputer) throw remoteForbidden("steering");
		const steer = await readAgentSteer(req);
		checkAccess();
		if (!ctx.projects.list().includes(project))
			throw apiError(404, "project_not_open", "the project is no longer open");
		const agent = await ctx.agent().steer(project.id, steer, conversation);
		return reply(agent, pending());
	}
	if (at("POST", "agent", "approval")) {
		const body = await parseBody(req, 1024);
		checkAccess();
		// each kind of request has an answer of its own, and a body is one of them
		const answers = ["approved", "decision", "stage_approved"].filter(
			(answer) => body[answer] !== undefined,
		);
		if (answers.length > 1)
			throw apiError(
				400,
				"bad_params",
				`Send one answer, not ${answers.join(" and ")}.`,
			);
		const key = { id: project.id, conversation };
		if (body.decision !== undefined) {
			if (!onThisComputer) throw remoteForbidden("permission request");
			answerRequest(ctx.agent(), key, body);
			return ok({});
		}
		if (body.stage_approved !== undefined) {
			if (!onThisComputer) throw remoteForbidden("approval card");
			await answerStage(ctx.agent(), key, body);
			return ok({});
		}
		if (typeof body.id !== "string" || typeof body.approved !== "boolean")
			throw apiError(
				400,
				"bad_params",
				"An approval ID and a boolean decision are required.",
			);
		if (
			!ctx.agent().ownsTurn(project.id, conversation) ||
			!ctx.productionApprovals.resolve(project.id, body.id, body.approved)
		)
			throw apiError(
				409,
				"approval_expired",
				"이 유료 작업 요청은 이미 처리되었거나 종료되었습니다.",
			);
		return ok({});
	}
	// 「템플릿 만들기」 (#2542): installs a skill, so only this Mac may ask for it
	if (at("POST", "agent", "template")) {
		if (!onThisComputer) throw remoteForbidden("making a template");
		const body = await parseBody(req, 1024);
		checkAccess();
		if (typeof body.id !== "string")
			throw apiError(400, "bad_params", '"id" must name the proposal');
		if (!ctx.projects.list().includes(project))
			throw apiError(404, "project_not_open", "the project is no longer open");
		await makeProposedTemplate(ctx, project, conversation, body.id);
		return reply(await ctx.agent().state(project.id, conversation), pending());
	}
	if (at("POST", "agent", "cancel")) {
		if (ctx.agent().ownsTurn(project.id, conversation))
			ctx.productionApprovals.cancel(project.id);
		// a stop that arrives after the 새 판's turn began is meant for that turn too (#2725)
		return reply(
			await ctx
				.agent()
				.cancel(project.id, conversation, (carried) =>
					ctx.productionApprovals.cancel(carried),
				),
		);
	}

	throw apiError(404, "not_found", "Unknown project agent operation.");
}

// Projectless journals have their own namespace, outside the project registry.
const WORKSPACE_AGENT = "fishcut:workspace";
export function createWorkspaceProject(ctx: RouteContext, name?: string) {
	const now = new Date();
	const dir = ctx.projects.newFolder(name, ctx.projectsRoot(), now);
	try {
		const result = ctx.projects.open(dir, {
			create: true,
			name: projectName(name, now),
		});
		if (result.opened)
			void refreshOpenedProjectFacts([result.project], ctx.jobs.dataDir);
		return result;
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	}
}

/** Refuses a 새 판 while the start window's conversation it takes its words from is answering (#2793). */
export const refuseAnsweringWorkspace = (
	ctx: Pick<RouteContext, "agent">,
	conversation: string,
) => ctx.agent().refuseAnswering(WORKSPACE_AGENT, conversation);

/** Why a 새 판 has not the words it was made with, in words that fit where no project is open. */
const NOT_TAKEN: Readonly<Record<string, string>> = {
	pi_conversation_not_found: "옮길 대화를 찾지 못했습니다.",
	pi_agent_busy: "그 대화가 아직 응답 중이었습니다.",
	pi_project_talked: "새 판의 대화에 이미 말이 있습니다.",
};

/**
 * What a 새 판 made by a post gets on its default conversation (#2793): the words of the start window's conversation
 * `conversation`, and a note of the post its original was published as. The edition is made by then, so nothing here
 * refuses the request. The answer is for a request that named a conversation.
 */
export async function talkAboutEdition(
	ctx: Pick<RouteContext, "agent">,
	edition: string,
	{ conversation, post }: { conversation?: string; post?: string | undefined },
): Promise<{ moved: boolean; reason?: string } | undefined> {
	let talk: { moved: boolean; reason?: string } | undefined;
	if (conversation !== undefined)
		try {
			talk = {
				moved: await ctx
					.agent()
					.carryTalk({ id: WORKSPACE_AGENT, conversation }, edition),
			};
		} catch (error) {
			console.error("a new edition could not take its conversation", {
				error: safeDiagnostic(error),
			});
			const why = error instanceof ApiError && NOT_TAKEN[error.body.code];
			talk = {
				moved: false,
				reason: `새 판은 만들었지만 대화는 옮기지 못했습니다.${why ? ` ${why}` : ""}`,
			};
		}
	// after the words it was made with
	if (post !== undefined)
		try {
			await ctx.agent().noteEditionSource(edition, post);
		} catch (error) {
			console.error("a new edition's conversation could not be told its post", {
				error: safeDiagnostic(error),
			});
		}
	return talk;
}

/**
 * `GET /api/agent/activity`: in which open projects an agent works now, what it does there and the approval it waits for
 * (#2520). It answers from memory and only reads.
 */
export function agentActivityRoute(
	ctx: Pick<RouteContext, "projects" | "agent" | "productionApprovals">,
): Response {
	const open = new Set(ctx.projects.list().map((project) => project.id));
	const activity = ctx
		.agent()
		.activity()
		.filter((turn) => open.has(turn.id))
		.map(
			({ id, conversation, by, action }): PiProjectActivity => ({
				project_id: id,
				conversation_id: conversation,
				...truthy({
					by,
					action,
					pending_approval: ctx.productionApprovals.pending(id),
				}),
			}),
		);
	return Response.json(
		{ ok: true, activity },
		{ headers: { "cache-control": "no-store" } },
	);
}

/**
 * The conversation without a project. This computer has it whole (`grant` absent: routes.ts refuses every other caller).
 * A tailnet device the Mac allowed has it too (#2520), as it has a project's conversation: its turns end when the Mac
 * turns the device off, it sees no installed skill and has none of the shell and file tools of a turn on this Mac
 * (#2565), and the project Pi makes for it gets the tools a prompt of the same device gets there. The new project's
 * folder is the daemon's own choice for every caller; no request names a path.
 */
export async function workspaceAgentRoute(
	req: Request,
	ctx: RouteContext,
	action: string,
	thisComputer: boolean,
	refreshSkills: (dataDir: string) => unknown,
	/**
	 * A page asked (a window here or a tailnet device), not the terminal chat: a project Pi makes for it is one the person
	 * opened in the app (#2656).
	 */
	byPerson: boolean,
	grant?: TailnetGrant,
) {
	const conversation =
		new URL(req.url).searchParams.get("conversation") ?? DEFAULT_CONVERSATION;
	// The default one is what this Mac goes on with (`agent prompt --workspace`). A device names the one it started, and
	// no list gives it another's id.
	const unnamed = conversation === DEFAULT_CONVERSATION && grant;
	if (
		!validConversation(conversation) ||
		(unnamed && action !== "conversations")
	)
		throw apiError(400, "bad_params", "대화 ID를 확인해 주세요.");
	const skillDataDir = grant ? undefined : ctx.jobs.dataDir;
	// a device's turn never has this Mac's shell and files (#2565), whatever the caller says about where it came from
	const onThisComputer = thisComputer && !grant;
	grant?.check();
	const host = ctx.agent();
	const key = { id: WORKSPACE_AGENT, conversation };
	const reply = (agent: PiAgentState) => {
		const told = onThisComputer ? agent : elsewhere(agent);
		return agentResponse(
			onThisComputer
				? withPermission(host, WORKSPACE_AGENT, told, { settable: true })
				: told,
		);
	};
	const operation = `${req.method} ${action}`;
	// Of this computer alone (#2572): the mode, the answer to a request, and a word into a turn that may hold its shell.
	if (
		!onThisComputer &&
		["PUT permission-mode", "POST approval", "POST steer"].includes(operation)
	)
		throw remoteForbidden(action);
	if (operation === "PUT permission-mode") {
		await setConversationMode(req, host, key);
		return reply(await host.state(WORKSPACE_AGENT, conversation));
	}
	if (operation === "POST approval") {
		answerRequest(host, key, await parseBody(req, 1024));
		return ok({});
	}
	if (operation === "POST conversations")
		return reply(await host.newConversation(WORKSPACE_AGENT));
	// a photo or video for the video this conversation will make: there is no project to import it into yet (#2718)
	if (operation === "POST attachments") {
		// it is refused when nobody began this conversation: its files could only wait out their days
		await host.state(WORKSPACE_AGENT, conversation);
		const { id, name, kind } = await keepPromptFile(
			req,
			ctx.jobs.dataDir,
			conversation,
			() => grant?.check(),
		);
		return ok({ attachment: { asset_id: id, name, kind } });
	}
	if (operation === "GET conversations")
		return Response.json(
			{ ok: true, conversations: await host.conversations(WORKSPACE_AGENT) },
			{ headers: { "cache-control": "no-store" } },
		);
	if (operation === "GET ")
		return reply(await host.state(WORKSPACE_AGENT, conversation));
	if (operation === "POST cancel")
		// A stop that arrives after the project turn began is meant for that turn too (#2241), and so is its pending approval.
		return reply(
			await host.cancel(WORKSPACE_AGENT, conversation, (project) =>
				ctx.productionApprovals.cancel(project),
			),
		);
	if (operation === "POST steer") {
		const steer = await readAgentSteer(req);
		const agent = await host.steer(WORKSPACE_AGENT, steer, conversation);
		// a request that was carried on is answered with its project's state
		return host.ownsTurn(WORKSPACE_AGENT, conversation)
			? reply(agent)
			: agentResponse(agent);
	}
	if (operation === "POST prompt") {
		const { pick, reference: named, ...prompt } = await readAgentPrompt(req);
		grant?.check();
		let picked: PickedPost | undefined;
		if (pick !== undefined) {
			// it names this person's published videos, which the conversation of this computer alone reads (#2685)
			if (!onThisComputer) throw remoteForbidden("naming a post");
			picked = pickedOnScreen(ctx.publishing, ctx.projects.list(), pick);
		}
		let reference: string | undefined;
		if (named !== undefined) {
			// 둘러보기 is what this person searched, follows and keeps (#2837)
			if (!onThisComputer) throw remoteForbidden("naming a reference");
			reference =
				ctx.referenceDiscovery &&
				(await attachedId(
					{
						discovery: ctx.referenceDiscovery,
						projects: ctx.projects,
						publisher: ctx.publishing,
						analysis: ctx.analysis,
					},
					named,
				));
			if (reference === undefined)
				throw apiError(
					404,
					"no_reference",
					"no post of 둘러보기 has this id: its search may have expired or its dataset was removed",
				);
		}
		let created: Project | undefined;
		const made = (project: Project) => {
			created = project;
			if (byPerson) ctx.projects.openedInApp(project);
		};
		const newProject = oneNewProject((id) => made(ctx.projects.get(id)));
		const tools = workspacePiTools(skillDataDir, [
			makeProjectCreateTool(
				(name) => {
					const { project } = createWorkspaceProject(ctx, name);
					made(project);
					return project.id;
				},
				newProject,
				// what this request names, or one before it in the conversation (#2718)
				async () => {
					if (!created) return {};
					// the project is made by now: when the conversation cannot be read there are still this request's own words
					const messages = await host.state(WORKSPACE_AGENT, conversation).then(
						(state) => state.messages,
						() => [],
					);
					const { moved, failed } = await movePromptFiles(
						ctx.jobs,
						created,
						conversation,
						[...messages.filter((m) => m.role === "user"), prompt]
							.map((said) => said.text)
							.join("\n"),
					);
					return {
						...(moved.length
							? {
									attachments: moved.map(({ id, name, kind }) => ({
										asset_id: id,
										name,
										kind,
									})),
								}
							: {}),
						...(failed.length ? { attachments_failed: failed } : {}),
					};
				},
			),
			// 지표 is asked about here, with no video open (#2685), and a 새 판 is made of a video it names (#2725); a
			// device's conversation does not get it, nor local background shells or worker subagents
			...(onThisComputer
				? [
						makeWorkspaceCliTool(ctx.socketPath, newProject),
						...makeBackgroundShellTools(
							host.backgroundShells,
							WORKSPACE_AGENT,
							ctx.jobs.dataDir,
						),
						makeSubagentRunTool((input, signal) =>
							host.runWorkerSubagent(
								WORKSPACE_AGENT,
								input,
								ctx.jobs.dataDir,
								signal,
								conversation,
							),
						),
					]
				: []),
		]);
		const carryOn = continuationIn(
			ctx,
			() => created,
			skillDataDir,
			onThisComputer,
			onThisComputer || grant !== undefined,
			prompt.unattended,
		);
		const continuation = (id: string) => {
			if (created?.id === id && skillDataDir) refreshSkills(skillDataDir);
			return carryOn(id);
		};
		return reply(
			await host.prompt(
				WORKSPACE_AGENT,
				{ ...prompt, picked, reference },
				tools,
				conversation,
				grant?.access,
				continuation,
				{
					onThisComputer,
					claudeCode: onThisComputer,
					cwd: ctx.jobs.dataDir,
					socketPath: ctx.socketPath,
					unattended: prompt.unattended,
				},
			),
		);
	}
	throw apiError(404, "not_found", "Unknown agent operation.");
}
