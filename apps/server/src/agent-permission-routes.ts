// The requests about the chat's permission mode (#2572), and what a request from the agent's own shell may not do.
// Everything here is for a person on this computer: the callers check that before they come here.
import {
	AGENT_SHELL_HEADER,
	isPiPermissionAnswer,
	isPiPermissionMode,
	PI_PERMISSION_ANSWERS,
	PI_PERMISSION_MODES,
	type PiAgentState,
	type PiPermissionMode,
} from "@fishcut/core/agent";
import type { ConversationKey } from "./agent-approvals.ts";
import { type ApiError, apiError } from "./errors.ts";
import type { JobRequest } from "./jobs.ts";
import type { PiAgentHost } from "./pi-agent.ts";
import { DEFAULT_CONVERSATION } from "./pi-conversations.ts";
import { type Body, parseBody } from "./route-io.ts";

/**
 * The state with what only this computer is told: the mode, and the question that waits. A paid one goes first, then the
 * script or the draft (#2791). `settable`
 * is false for a conversation that has no mode (an analysis project, #2541).
 */
export function withPermission(
	host: PiAgentHost,
	id: string,
	agent: PiAgentState,
	{
		paid,
		settable,
	}: { paid?: PiAgentState["pending_approval"]; settable: boolean },
): PiAgentState {
	const { modes, requests, stages } = host.permissions;
	const conversation = agent.conversation_id ?? DEFAULT_CONVERSATION;
	const asks = host.ownsTurn(id, conversation);
	const before = paid ?? (asks ? stages.pending(id) : undefined);
	const first = before ?? (asks ? requests.pending(id) : undefined);
	const waiting = (asks ? requests.count(id) : 0) - (before || !first ? 0 : 1);
	return {
		...agent,
		...(settable ? { permission_mode: modes.of({ id, conversation }) } : {}),
		...(first ? { pending_approval: first } : {}),
		...(waiting > 0 ? { approvals_waiting: waiting } : {}),
	};
}

async function modeOf(req: Request): Promise<PiPermissionMode> {
	const { mode } = await parseBody(req, 1024);
	if (isPiPermissionMode(mode)) return mode;
	throw apiError(
		400,
		"bad_params",
		`"mode" must be one of ${PI_PERMISSION_MODES.join(", ")}`,
	);
}

/**
 * `PUT .../agent/permission-mode`: from the next tool call on, also in a turn that runs. Going to YOLO also answers the
 * questions that wait in this conversation (the user's decision, #2572); a paid job, the script and the draft still wait
 * for their own answer.
 */
export async function setConversationMode(
	req: Request,
	host: PiAgentHost,
	key: ConversationKey,
): Promise<void> {
	const mode = await modeOf(req);
	host.permissions.modes.set(key, mode);
	if (mode === "yolo" && host.ownsTurn(key.id, key.conversation))
		host.permissions.requests.release(key.id);
}

/** `GET` and `PUT /api/agent/permission-mode`: what a new conversation starts in. */
export async function defaultModeRoute(
	req: Request,
	host: PiAgentHost,
): Promise<Response> {
	const { modes } = host.permissions;
	if (req.method === "PUT") modes.setDefault(await modeOf(req));
	else if (req.method !== "GET")
		throw apiError(404, "not_found", "Unknown agent operation.");
	return Response.json(
		{ ok: true, default_permission_mode: modes.default },
		{ headers: { "cache-control": "no-store" } },
	);
}

/** `POST .../agent/approval` with `{id, decision}`: the answer to a permission request. `{id, approved}` never is one. */
export function answerRequest(
	host: PiAgentHost,
	key: ConversationKey,
	{ id, decision }: Body,
): void {
	if (typeof id !== "string" || !isPiPermissionAnswer(decision))
		throw apiError(
			400,
			"bad_params",
			`A request ID and a "decision" of ${PI_PERMISSION_ANSWERS.join(", ")} are required.`,
		);
	if (
		!host.ownsTurn(key.id, key.conversation) ||
		!host.permissions.requests.answer(key.id, id, decision)
	)
		throw apiError(
			409,
			"approval_expired",
			"이 권한 요청은 이미 처리되었거나 종료되었습니다.",
		);
}

// ---------- the agent's own shell ----------

// The CLI sends this header when it was started from the agent's shell (AGENT_SHELL_ENV). It stops an accident: an
// agent that runs the CLI in its shell instead of fishcut_cli. A program that leaves the header out is not stopped by
// it; only the sandbox, which has no way to the daemon, stops that one (README 「권한 모드」).
export const fromAgentShell = (req: Request): boolean =>
	req.headers.has(AGENT_SHELL_HEADER);

const refused = (message: string) =>
	apiError(403, "agent_shell_refused", message);
const PUBLISH =
	"Publishing needs a person's approval and cannot be started from the agent's shell. Prepare the video and its copy with fishcut_cli, then ask the user to publish it on Fishcut's 게시 screen.";

/** Why a request from the agent's shell is refused by its address, whatever it holds. */
export function agentShellRefusal(
	req: Request,
	parts: readonly string[],
): ApiError | undefined {
	if (!fromAgentShell(req) || req.method === "GET") return;
	const last = parts.at(-1);
	const agent = parts[1] === "agent" || parts[3] === "agent";
	if (agent && (last === "permission-mode" || last === "approval"))
		return refused(
			"Only the user sets the permission mode and answers a request. Ask them to do it in Fishcut.",
		);
	const path = parts.join("/");
	if (
		path === "api/publishing/manage/apply" ||
		/^api\/projects\/[^/]+\/publishing\/schedules$/.test(path)
	)
		return refused(PUBLISH);
	return;
}

/** For `JobQueue.submit`: refuses an upload or a job that costs money when the agent's shell asks for it. */
export function agentShellJobs(
	req: Request,
	bills: (provider: string) => boolean,
): NonNullable<JobRequest["check"]> | undefined {
	if (!fromAgentShell(req)) return undefined;
	return (type, params, worker) => {
		if (type === "publish.upload") throw refused(PUBLISH);
		if (
			params.confirm_paid === true ||
			worker?.allow_paid === true ||
			Object.entries(worker ?? {}).some(
				([key, value]) =>
					/(^|_)provider$/.test(key) &&
					typeof value === "string" &&
					bills(value),
			)
		)
			throw refused(
				"This job costs money and needs a person's approval, so it cannot be started from the agent's shell. Start it with fishcut_cli: the user is asked there.",
			);
	};
}
