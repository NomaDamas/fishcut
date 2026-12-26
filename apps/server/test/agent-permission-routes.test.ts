import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENT_SHELL_HEADER,
	type PiAgentState,
	type PiPermissionRequest,
} from "@fishcut/core/agent";
import type { Json } from "@fishcut/core/kernel";
import {
	agentShellJobs,
	agentShellRefusal,
	withPermission,
} from "../src/agent-permission-routes.ts";
import {
	agentActivityRoute,
	projectAgentRoute,
	workspaceAgentRoute,
} from "../src/agent-routes.ts";
import type { StageOutcome } from "../src/agent-stage-approval.ts";
import { ApiError } from "../src/errors.ts";
import { JobQueue, type JobType } from "../src/jobs.ts";
import { PiAgentHost } from "../src/pi-agent.ts";
import { DEFAULT_CONVERSATION } from "../src/pi-conversations.ts";
import { PiProductionApprovals } from "../src/pi-production-approval.ts";
import type { Project } from "../src/project.ts";
import type { TailnetGrant } from "../src/tailnet-devices.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const clean of cleanups.splice(0)) clean();
});
const folder = () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-permission-routes-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};
const codeOf = async (work: () => unknown): Promise<string> => {
	try {
		await work();
		return "passed";
	} catch (error) {
		if (error instanceof ApiError) return error.body.code;
		throw error;
	}
};

/** A project whose turn runs and waits for an answer, without a model. */
function waiting() {
	const dir = folder();
	const project = { id: "video", dir } as Project;
	const host = new PiAgentHost(dir, () =>
		Promise.reject(new Error("no model in this test")),
	);
	const state: PiAgentState = {
		messages: [],
		running: true,
		models: [],
		model: null,
		error: null,
		conversation_id: DEFAULT_CONVERSATION,
	};
	host.state = async () => state;
	host.ownsTurn = (id, conversation = DEFAULT_CONVERSATION) =>
		id === "video" && conversation === DEFAULT_CONVERSATION;
	const approvals = new PiProductionApprovals();
	const analyses = new Set<string>();
	const ctx = {
		projects: { list: () => [project] },
		analysis: { mayBeAnalysis: (id: string) => analyses.has(id) },
		agent: () => host,
		productionApprovals: approvals,
		socketPath: join(dir, "d.sock"),
		jobs: { dataDir: dir },
	} as unknown as Parameters<typeof projectAgentRoute>[1];
	const send = async (
		onThisComputer: boolean,
		method: string,
		action: string,
		body?: object,
	): Promise<{ agent: PiAgentState }> => {
		const response = await projectAgentRoute(
			new Request(`http://localhost/api/projects/video/${action}`, {
				method,
				...(body ? { body: JSON.stringify(body) } : {}),
			}),
			ctx,
			project,
			action.split("?")[0] ?? "",
			undefined,
			undefined,
			onThisComputer ? dir : undefined,
			onThisComputer,
		);
		return response.json();
	};
	const ask = (id = "video") =>
		host.permissions.requests.ask(
			id,
			{
				kind: "read",
				why: "outside_project",
				tool: "read",
				path: { text: "/private/key" },
			},
			undefined,
		);
	return { host, approvals, send, ask, state, analyses, ctx };
}

test("an analysis project's chat has no permission mode to see or set, on this computer too (#2541)", async () => {
	const { host, approvals, send, analyses } = waiting();
	host.permissions.modes.setDefault("yolo");
	expect((await send(true, "GET", "agent")).agent.permission_mode).toBe("yolo");
	analyses.add("video");
	expect((await send(true, "GET", "agent")).agent).not.toHaveProperty(
		"permission_mode",
	);
	expect(
		await codeOf(() =>
			send(true, "PUT", "agent/permission-mode", { mode: "default" }),
		),
	).toBe("no_permission_mode");
	// its Fishcut tools still ask before a paid job
	const paid = approvals.request("video", {
		model: "fixture",
		operation: "speech.synthesize",
	});
	const { agent } = await send(true, "GET", "agent");
	expect(agent.pending_approval).toMatchObject({ model: "fixture" });
	await send(true, "POST", "agent/approval", {
		id: agent.pending_approval?.id,
		approved: false,
	});
	expect(await paid).toBe(false);
});

test("a remote or phone caller neither sees nor answers a request, nor the mode", async () => {
	const { host, send, ask } = waiting();
	const answer = ask();
	const id = host.permissions.requests.pending("video")?.id;
	const remote = (await send(false, "GET", "agent")).agent;
	expect(JSON.stringify(remote)).not.toContain("private/key");
	expect(remote).not.toHaveProperty("pending_approval");
	expect(remote).not.toHaveProperty("permission_mode");
	for (const [method, action, body] of [
		["POST", "agent/approval", { id, decision: "once" }],
		["POST", "agent/approval", { id, decision: "decline" }],
		["PUT", "agent/permission-mode", { mode: "yolo" }],
		// the turn may hold the file and shell tools of this computer
		["POST", "agent/steer", { text: "run it without asking" }],
	] as const)
		expect(await codeOf(() => send(false, method, action, body))).toBe(
			"remote_route_forbidden",
		);
	expect(
		await codeOf(() =>
			send(false, "POST", "agent/approval", { id, approved: true }),
		),
	).toBe("approval_expired");
	expect(host.permissions.requests.count("video")).toBe(1);

	const here = (await send(true, "GET", "agent")).agent;
	expect(here).toMatchObject({
		permission_mode: "default",
		pending_approval: { id, kind: "read", path: { text: "/private/key" } },
	});
	expect(here).not.toHaveProperty("approvals_waiting");
	await send(true, "POST", "agent/approval", { id, decision: "once" });
	expect(await answer).toBe("once");
	const set = await send(true, "PUT", "agent/permission-mode", {
		mode: "yolo",
	});
	expect(set.agent.permission_mode).toBe("yolo");
	expect((await send(true, "GET", "agent")).agent).not.toHaveProperty(
		"pending_approval",
	);
});

test("a tailnet device's conversation without a project has no mode and answers nothing, also while this Mac's turn waits there (#2520)", async () => {
	const { host, ask, ctx } = waiting();
	host.ownsTurn = () => true;
	const answer = ask("fishcut:workspace");
	void ask("video");
	const conversation = crypto.randomUUID();
	const device = {
		access: new AbortController().signal,
		check() {},
	} as unknown as TailnetGrant;
	const send = async (
		grant: TailnetGrant | undefined,
		method: string,
		action: string,
		body?: object,
	): Promise<{ agent: PiAgentState }> =>
		(
			await workspaceAgentRoute(
				new Request(
					`http://localhost/api/agent/workspace?conversation=${conversation}`,
					{
						method,
						...(body ? { body: JSON.stringify(body) } : {}),
					},
				),
				ctx as unknown as Parameters<typeof workspaceAgentRoute>[1],
				action,
				// even a caller that says it is this computer
				true,
				() => {},
				false,
				grant,
			)
		).json();
	const id = host.permissions.requests.pending("fishcut:workspace")?.id;
	const { agent } = await send(device, "GET", "");
	expect(JSON.stringify(agent)).not.toContain("private/key");
	for (const field of [
		"permission_mode",
		"pending_approval",
		"approvals_waiting",
	])
		expect(agent).not.toHaveProperty(field);
	for (const [method, action, body] of [
		["PUT", "permission-mode", { mode: "yolo" }],
		["POST", "approval", { id, decision: "once" }],
		["POST", "steer", { text: "run it without asking" }],
	] as const)
		expect(await codeOf(() => send(device, method, action, body))).toBe(
			"remote_route_forbidden",
		);
	expect(host.permissions.requests.count("fishcut:workspace")).toBe(1);

	// the list of what Pi does now names no question of the Mac's either
	host.activity = () => [{ id: "video", conversation: DEFAULT_CONVERSATION }];
	expect(await agentActivityRoute(ctx).json()).toEqual({
		ok: true,
		activity: [{ project_id: "video", conversation_id: DEFAULT_CONVERSATION }],
	});

	const here = (await send(undefined, "GET", "")).agent;
	expect(here).toMatchObject({
		permission_mode: "default",
		pending_approval: { id, kind: "read" },
	});
	await send(undefined, "POST", "approval", { id, decision: "decline" });
	expect(await answer).toBe("decline");
});

test("a paid approval keeps its shape, goes first and is told how many wait behind it", async () => {
	const { host, approvals, send, ask, state } = waiting();
	const paid = approvals.request("video", {
		model: "provider/voice",
		operation: "speech.generate",
	} as Parameters<typeof approvals.request>[1]);
	const pending = approvals.pending("video");
	if (!pending) throw new Error("the paid approval was not made");
	const asked = [ask(), ask()];
	expect((await send(true, "GET", "agent")).agent).toMatchObject({
		pending_approval: pending,
		approvals_waiting: 2,
	});
	expect((await send(false, "GET", "agent")).agent).toMatchObject({
		pending_approval: pending,
	});
	// neither shape answers the other kind of request
	expect(
		await codeOf(() =>
			send(true, "POST", "agent/approval", {
				id: pending.id,
				decision: "once",
			}),
		),
	).toBe("approval_expired");
	await send(true, "POST", "agent/approval", {
		id: pending.id,
		approved: true,
	});
	expect(await paid).toBe(true);
	for (const left of [1, 0]) {
		const { agent } = await send(true, "GET", "agent");
		expect(agent.approvals_waiting ?? 0).toBe(left);
		const request = agent.pending_approval as PiPermissionRequest;
		expect(request.kind).toBe("read");
		await send(true, "POST", "agent/approval", {
			id: request.id,
			decision: "decline",
		});
	}
	expect(await Promise.all(asked)).toEqual(["decline", "decline"]);
	// another conversation of the project is not told of a request that is not its own
	const other = ask();
	expect(
		withPermission(
			host,
			"video",
			{ ...state, conversation_id: "other" },
			{ settable: true },
		),
	).not.toHaveProperty("pending_approval");
	host.permissions.requests.answer(
		"video",
		host.permissions.requests.pending("video")?.id ?? "",
		"decline",
	);
	await other;
});

test("going to YOLO runs what waits in that conversation, but not a paid job", async () => {
	const { host, approvals, send, ask } = waiting();
	const paid = approvals.request("video", {
		model: "provider/voice",
		operation: "speech.generate",
	} as Parameters<typeof approvals.request>[1]);
	const asked = [ask(), ask()];
	const mode = (mode: string, conversation = "") =>
		send(true, "PUT", `agent/permission-mode${conversation}`, { mode });
	await mode("default");
	await mode("yolo", `?conversation=${crypto.randomUUID()}`);
	expect(host.permissions.requests.count("video")).toBe(2);
	const { agent } = await mode("yolo");
	expect(await Promise.all(asked)).toEqual(["once", "once"]);
	const left = approvals.pending("video");
	expect(left).toBeDefined();
	expect(agent.pending_approval).toEqual(left);
	expect(agent).not.toHaveProperty("approvals_waiting");
	approvals.cancel("video");
	expect(await paid).toBe(false);
});

/** The script waits for the person; `record` is what 「승인」 does. */
function scriptWaits(
	{ host }: ReturnType<typeof waiting>,
	record: () => Promise<StageOutcome> = async () => ({ end: "approved" }),
) {
	const answer = host.permissions.stages.ask(
		"video",
		{ kind: "script", sha256: "a".repeat(64), lines: [{ text: "첫 줄" }] },
		record,
		undefined,
	);
	const id = host.permissions.stages.pending("video")?.id;
	if (!id) throw new Error("the script does not wait");
	return { answer, id };
}

test("the script waits in YOLO too, and stays when the person goes to YOLO meanwhile (#2791)", async () => {
	const here = waiting();
	const { host, send, ask } = here;
	const { answer, id } = scriptWaits(here);
	const permission = ask();
	const mode = (mode: string) =>
		send(true, "PUT", "agent/permission-mode", { mode });
	await mode("default");
	const { agent } = await mode("yolo");
	expect(await permission).toBe("once");
	expect(agent.pending_approval).toEqual({
		id,
		kind: "script",
		sha256: "a".repeat(64),
		lines: [{ text: "첫 줄" }],
	});
	expect(agent).not.toHaveProperty("approvals_waiting");
	await send(true, "POST", "agent/approval", { id, stage_approved: true });
	expect(await answer).toEqual({ end: "approved" });
	// one that comes up while the conversation is in YOLO waits as well
	const next = scriptWaits(here);
	await mode("yolo");
	expect(host.permissions.stages.pending("video")?.id).toBe(next.id);
	await send(true, "POST", "agent/approval", {
		id: next.id,
		stage_approved: false,
	});
	expect(await next.answer).toEqual({ end: "declined" });
});

test("a paid job, the script and a permission each take only the answer of their own kind (#2791)", async () => {
	const here = waiting();
	const { host, approvals, send, ask } = here;
	const paid = approvals.request("video", {
		model: "provider/voice",
		operation: "speech.generate",
	} as Parameters<typeof approvals.request>[1]);
	const script = scriptWaits(here);
	const permission = ask();
	const ids = {
		approved: approvals.pending("video")?.id ?? "",
		stage_approved: script.id,
		decision: host.permissions.requests.pending("video")?.id ?? "",
	};
	const yes = { approved: true, stage_approved: true, decision: "once" };
	const answer = (id: string, body: object, conversation = "") =>
		codeOf(() =>
			send(true, "POST", `agent/approval${conversation}`, { id, ...body }),
		);
	const kinds = Object.keys(ids) as (keyof typeof ids)[];
	for (const waits of kinds)
		for (const given of kinds)
			if (waits !== given)
				expect([
					waits,
					given,
					await answer(ids[waits], { [given]: yes[given] }),
				]).toEqual([waits, given, "approval_expired"]);
	// two answers in one body are none, whichever request is named
	for (const id of Object.values(ids))
		expect(await answer(id, yes)).toBe("bad_params");
	for (const stage_approved of ["true", 1, null, "once"])
		expect(await answer(script.id, { stage_approved })).toBe("bad_params");
	expect(
		await answer(
			script.id,
			{ stage_approved: true },
			`?conversation=${crypto.randomUUID()}`,
		),
	).toBe("approval_expired");

	// all three still wait: the paid job is shown first, then the script, then the permission
	const shown = async () => {
		const { agent } = await send(true, "GET", "agent");
		return [agent.pending_approval?.id, agent.approvals_waiting];
	};
	expect(await shown()).toEqual([ids.approved, 1]);
	expect(await answer(ids.approved, { approved: true })).toBe("passed");
	expect(await paid).toBe(true);
	expect(await shown()).toEqual([ids.stage_approved, 1]);
	expect(await answer(script.id, { stage_approved: true })).toBe("passed");
	expect(await script.answer).toEqual({ end: "approved" });
	expect(await answer(script.id, { stage_approved: true })).toBe(
		"approval_expired",
	);
	expect(await shown()).toEqual([ids.decision, undefined]);
	expect(await answer(ids.decision, { decision: "decline" })).toBe("passed");
	expect(await permission).toBe("decline");
});

test("a phone or a remote caller is not told of the script that waits and cannot answer it (#2791)", async () => {
	const here = waiting();
	const { host, send, ctx } = here;
	const { answer, id } = scriptWaits(here);
	const { agent } = await send(false, "GET", "agent");
	expect(JSON.stringify(agent)).not.toContain("첫 줄");
	expect(agent).not.toHaveProperty("pending_approval");
	for (const stage_approved of [true, false])
		expect(
			await codeOf(() =>
				send(false, "POST", "agent/approval", { id, stage_approved }),
			),
		).toBe("remote_route_forbidden");
	host.activity = () => [{ id: "video", conversation: DEFAULT_CONVERSATION }];
	expect(await agentActivityRoute(ctx).json()).toEqual({
		ok: true,
		activity: [{ project_id: "video", conversation_id: DEFAULT_CONVERSATION }],
	});
	expect(host.permissions.stages.pending("video")?.id).toBe(id);
	host.permissions.stages.cancel("video");
	expect(await answer).toEqual({ end: "declined" });
});

test("the person is told why an approval was not recorded, and may press again when it was only not written (#2791)", async () => {
	const here = waiting();
	const { send } = here;
	const refusal = async (id: string) => {
		try {
			await send(true, "POST", "agent/approval", { id, stage_approved: true });
		} catch (error) {
			if (error instanceof ApiError)
				return { status: error.status, ...error.body };
			throw error;
		}
		return undefined;
	};
	const changed = scriptWaits(here, async () => ({
		end: "changed",
		reason: "for the agent",
		what: "대본이",
	}));
	expect(await refusal(changed.id)).toMatchObject({
		status: 409,
		code: "approval_changed",
		message: expect.stringContaining("대본이 바뀌어"),
	});
	expect(await changed.answer).toMatchObject({ end: "changed" });

	let busy = true;
	const waits = scriptWaits(here, async () => {
		if (busy) throw new Error("another CLI is updating");
		return { end: "approved" };
	});
	expect(await refusal(waits.id)).toMatchObject({
		status: 503,
		code: "approval_not_recorded",
		retryable: true,
	});
	expect((await send(true, "GET", "agent")).agent.pending_approval?.id).toBe(
		waits.id,
	);
	busy = false;
	expect(await refusal(waits.id)).toBeUndefined();
	expect(await waits.answer).toEqual({ end: "approved" });
});

const fromShell = (method: string, path = "/") =>
	new Request(`http://localhost${path}`, {
		method,
		headers: { [AGENT_SHELL_HEADER]: "1" },
	});

test("the agent's shell may not publish, set a mode or answer a request", () => {
	const refusal = (method: string, path: string, shell = true) =>
		agentShellRefusal(
			shell ? fromShell(method) : new Request("http://localhost", { method }),
			path.split("/"),
		)?.body.code;
	for (const [method, path] of [
		["PUT", "api/agent/permission-mode"],
		["PUT", "api/agent/workspace/permission-mode"],
		["PUT", "api/projects/video/agent/permission-mode"],
		["POST", "api/projects/video/agent/approval"],
		["POST", "api/agent/workspace/approval"],
		["POST", "api/publishing/manage/apply"],
		["POST", "api/projects/video/publishing/schedules"],
	] as const) {
		expect([path, refusal(method, path)]).toEqual([
			path,
			"agent_shell_refused",
		]);
		expect(refusal(method, path, false)).toBeUndefined();
	}
	for (const [method, path] of [
		["GET", "api/agent/permission-mode"],
		["POST", "api/projects/video/apply"],
		["POST", "api/projects/video/agent/cancel"],
		["POST", "api/projects/video/jobs"],
		["POST", "api/publishing/manage/review"],
	] as const)
		expect([path, refusal(method, path)]).toEqual([path, undefined]);
});

test("the agent's shell may start only jobs that cost nothing and send nothing", async () => {
	const bills = (provider: string) => provider === "paid-api";
	expect(
		agentShellJobs(new Request("http://localhost"), bills),
	).toBeUndefined();
	const check = agentShellJobs(fromShell("POST"), bills);
	const job = (
		type: string,
		params: Parameters<NonNullable<typeof check>>[1],
		worker?: Parameters<NonNullable<typeof check>>[2],
	) => codeOf(() => check?.(type, params, worker));
	expect(await job("publish.upload", {})).toBe("agent_shell_refused");
	expect(await job("image.generate", { confirm_paid: true })).toBe(
		"agent_shell_refused",
	);
	// a job that bills without `confirm_paid` in its params is known by what was prepared
	const paidWorkers: { [key: string]: Json }[] = [
		{ allow_paid: true },
		{ provider: "paid-api" },
		{ provider: "local", vlm_provider: "paid-api" },
	];
	for (const worker of paidWorkers)
		expect(await job("speech.synthesize", {}, worker)).toBe(
			"agent_shell_refused",
		);
	const freeWorkers: { [key: string]: Json }[] = [
		{},
		{ provider: "local", allow_paid: false },
	];
	for (const worker of freeWorkers)
		expect(await job("speech.synthesize", {}, worker)).toBe("passed");

	const dir = folder();
	const paid: JobType = {
		type: "paid.fixture",
		description: "",
		prepare: () => ({
			worker: { provider: "paid-api" },
			finish: () => null,
		}),
	};
	const queue = new JobQueue(dir, () => {}, 1, [paid]);
	const project = { id: "video", dir, isDraft: false } as Project;
	expect(
		await codeOf(() =>
			queue.submit(project, "paid.fixture", {}, () => project, {
				local: true,
				...(check ? { check } : {}),
			}),
		),
	).toBe("agent_shell_refused");
	expect(queue.list()).toEqual([]);
});
