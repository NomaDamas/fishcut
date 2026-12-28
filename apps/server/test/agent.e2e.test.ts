// The real socket and guarded web port share one daemon-scoped agent. The host is stubbed to avoid credentials
// and network model calls while still testing acceptance, cancellation, project isolation, and request validation.
import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import {
	PI_AGENT_MAX_MODEL_LENGTH,
	PI_AGENT_MAX_PROMPT_LENGTH,
	type PiAgentProvider,
	type PiAgentState,
} from "@fishcut/core/agent";
import { cleanup, cli, tempDir } from "../../cli/test/helpers.ts";
import { Daemon } from "../src/daemon.ts";
import { apiError } from "../src/errors.ts";
import { PiAgentHost } from "../src/pi-agent.ts";

test("agent transport scopes the conversation and protects the web port", async () => {
	const root = tempDir("fc-agent.");
	const dataDir = join(root, "data");
	const first = join(root, "first");
	const second = join(root, "second");
	const states = new Map<string, PiAgentState>();
	const model = "fake/review";
	const empty: PiAgentState = {
		messages: [],
		running: false,
		models: [{ id: model, label: "Fake review" }],
		model: null,
		error: null,
	};
	const state = (id: string) => states.get(id) ?? empty;
	const catalog = {
		models: empty.models,
		model,
		default_model: null as string | null,
	};
	const providers: PiAgentProvider[] = [
		{
			id: "local-gateway",
			name: "Local Gateway",
			configured: true,
			built_in: false,
			auth_kind: "api_key",
			connect: ["api_key"],
			models: [
				{
					id: "qwen-mini",
					label: "qwen-mini",
					api: "openai-completions",
					reasoning: false,
				},
			],
		},
	];
	const listProviders = spyOn(
		PiAgentHost.prototype,
		"providers",
	).mockResolvedValue(providers);
	const registerProvider = spyOn(
		PiAgentHost.prototype,
		"registerProvider",
	).mockResolvedValue({ providers, catalog });
	const removeProvider = spyOn(
		PiAgentHost.prototype,
		"removeProvider",
	).mockResolvedValue({ providers: [], catalog });
	const save = spyOn(
		PiAgentHost.prototype,
		"setDefaultModel",
	).mockImplementation(async (value) => {
		if (value !== model && value !== null)
			throw apiError(400, "bad_params", "choose a model");
		catalog.default_model = value;
		return catalog;
	});
	const listModels = spyOn(PiAgentHost.prototype, "catalog").mockResolvedValue(
		catalog,
	);
	const running = spyOn(PiAgentHost.prototype, "isRunning").mockImplementation(
		(id) => state(id).running,
	);
	const count = Object.getOwnPropertyDescriptor(
		PiAgentHost.prototype,
		"runningCount",
	);
	if (!count) throw new Error("Pi agent is missing its running-count getter");
	Object.defineProperty(PiAgentHost.prototype, "runningCount", {
		...count,
		get: () => [...states.values()].filter((value) => value.running).length,
	});
	const read = spyOn(PiAgentHost.prototype, "state").mockImplementation(
		async (id) => state(id),
	);
	const prompt = spyOn(PiAgentHost.prototype, "prompt").mockImplementation(
		async (id, input) => {
			const previous = state(id);
			if (previous.running)
				throw apiError(
					409,
					"pi_agent_busy",
					"The project agent is responding.",
				);
			const next: PiAgentState = {
				...previous,
				messages: [...previous.messages, { role: "user", text: input.text }],
				running: true,
				model: input.model ?? previous.model,
				actions: [
					{ id: "fake-tool-1", tool: "project_inspect", status: "running" },
				],
			};
			states.set(id, next);
			return next;
		},
	);
	const cancel = spyOn(PiAgentHost.prototype, "cancel").mockImplementation(
		async (id) => {
			const current = state(id);
			const next: PiAgentState = {
				...current,
				running: false,
				actions: current.actions?.map((action) => ({
					...action,
					status: "failed",
				})),
			};
			states.set(id, next);
			return next;
		},
	);
	let daemon: Daemon | undefined;
	try {
		daemon = Daemon.launch({ dataDir, projectsRoot: join(root, "projects") });
		const run = (...args: string[]) =>
			cli(dataDir, ["--no-start", "--json", ...args]);
		const providerList = await run("agent", "providers", "list");
		expect(providerList.code, providerList.stderr || providerList.stdout).toBe(
			0,
		);
		expect(providerList.json.providers).toEqual(providers);
		const registered = await run(
			"agent",
			"providers",
			"register",
			"local-gateway",
			"--params",
			JSON.stringify({ api_key: "secret", models: [{ id: "qwen-mini" }] }),
		);
		expect(registered.code, registered.stderr || registered.stdout).toBe(0);
		expect(registerProvider.mock.calls[0]?.[0]).toMatchObject({
			id: "local-gateway",
			api_key: "secret",
		});
		const removed = await run("agent", "providers", "remove", "local-gateway");
		expect(removed.code, removed.stderr || removed.stdout).toBe(0);
		expect(removeProvider).toHaveBeenCalledWith("local-gateway");
		const models = await fetch("http://localhost/api/agent/models", {
			unix: daemon.socketPath,
		});
		expect(models.status).toBe(200);
		expect(await models.json()).toEqual({
			ok: true,
			...catalog,
			default_permission_mode: "default",
		});
		expect(daemon.projects.list()).toHaveLength(0);
		expect(read).not.toHaveBeenCalled();
		expect((await fetch(`${daemon.url}/api/agent/models`)).status).toBe(401);
		const writePath = "/api/agent/models/default";
		expect(
			(
				await fetch(daemon.url + writePath, {
					method: "PUT",
					body: JSON.stringify({ model }),
				})
			).status,
		).toBe(401);
		expect((await run("agent", "default-model")).json.default_model).toBeNull();
		expect(
			(await run("agent", "default-model", model)).json.default_model,
		).toBe(model);
		expect(
			(await run("agent", "default-model", "--reset")).json.default_model,
		).toBeNull();
		expect(daemon.projects.list()).toHaveLength(0);
		const made = await run("create", first, "--name", "First");
		expect(made.code, made.stderr || made.stdout).toBe(0);
		const other = await run("create", second, "--name", "Second");
		expect(other.code, other.stderr || other.stdout).toBe(0);
		const id = made.json.project.id as string;
		const base = `/api/projects/${encodeURIComponent(id)}/agent`;
		const socket = daemon.socketPath;
		const local = (path: string, body?: string) =>
			fetch(`http://localhost${path}`, {
				unix: socket,
				...(body === undefined ? {} : { method: "POST", body }),
			});

		const newThread = await run("agent", "new", "--project", first);
		expect(newThread.code, newThread.stderr || newThread.stdout).toBe(0);
		const history = (await run("agent", "history", "--all")).json.conversations;
		expect(history).toHaveLength(1);
		expect(history[0]).toMatchObject({ project_id: id, title: "새 대화" });
		expect(
			(await run("agent", "history", "--project", second)).json.conversations,
		).toEqual([]);
		expect((await fetch(`${daemon.url}/api/agent/conversations`)).status).toBe(
			401,
		);

		expect((await run("agent", "status", "--project", first)).json).toEqual({
			ok: true,
			agent: { ...empty, permission_mode: "default" },
		});
		expect((await local("/api/projects/unknown/agent")).status).toBe(404);
		expect((await local("/api/projects/%GG/agent")).status).toBe(400);
		for (const body of [
			"{}",
			"[]",
			JSON.stringify({ text: " " }),
			JSON.stringify({ text: 1 }),
			JSON.stringify({ text: "a".repeat(PI_AGENT_MAX_PROMPT_LENGTH + 1) }),
			JSON.stringify({ text: "inspect", model: 1 }),
			JSON.stringify({ text: "inspect", model: "" }),
			JSON.stringify({
				text: "inspect",
				model: "a".repeat(PI_AGENT_MAX_MODEL_LENGTH + 1),
			}),
		]) {
			const invalid = await local(`${base}/prompt`, body);
			expect(invalid.status).toBe(400);
		}
		const malformed = await local(`${base}/prompt`, "{ private-prompt-text");
		expect(malformed.status).toBe(400);
		expect(await malformed.text()).not.toContain("private-prompt-text");
		expect(
			(
				await local(
					`${base}/prompt`,
					JSON.stringify({ text: "🙂".repeat(20_000) }),
				)
			).status,
		).toBe(413);
		expect(prompt).not.toHaveBeenCalled();

		const launched = (await (await local("/api/launch-url")).json()) as {
			url: string;
		};
		const window = await fetch(launched.url, { redirect: "manual" });
		const cookie = window.headers.get("set-cookie")?.split(";")[0];
		expect(cookie).toBeDefined();
		const body = JSON.stringify({ text: "Review the current clip", model });
		const url = `${daemon.url}${base}/prompt`;
		const origin = daemon.url;
		expect((await fetch(url, { method: "POST", body })).status).toBe(401);
		expect(
			(
				await fetch(url, {
					method: "POST",
					body,
					headers: { cookie: cookie ?? "", origin: "https://other.invalid" },
				})
			).status,
		).toBe(403);
		const accepted = await fetch(url, {
			method: "POST",
			body,
			headers: { cookie: cookie ?? "", origin },
		});
		expect(accepted.status).toBe(200);
		expect(accepted.headers.get("cache-control")).toBe("no-store");
		expect(await accepted.json()).toMatchObject({
			ok: true,
			agent: {
				running: true,
				model,
				actions: [
					{ id: "fake-tool-1", tool: "project_inspect", status: "running" },
				],
			},
		});
		const status = await run("agent", "status", "--project", first);
		expect(status.json.agent.actions).toEqual([
			{ id: "fake-tool-1", tool: "project_inspect", status: "running" },
		]);
		expect(prompt.mock.calls[0]?.[0]).toBe(id);
		const health = await (await local("/health")).json();
		expect(health).toMatchObject({ idle: false, activity: { agent_turns: 1 } });
		const blocked = await local("/api/shutdown", '{"if_idle":true}');
		expect(blocked.status).toBe(409);
		expect(await blocked.json()).toMatchObject({
			error: { code: "daemon_busy" },
		});
		expect((await local(`/api/projects/${id}/close`, "{}")).status).toBe(409);
		const busy = await local(`${base}/prompt`, body);
		expect(busy.status).toBe(409);
		expect(await busy.json()).toMatchObject({
			error: { code: "pi_agent_busy" },
		});
		expect(
			(await run("agent", "status", "--project", second)).json.agent,
		).toEqual({ ...empty, permission_mode: "default" });
		expect(
			(await run("agent", "cancel", "--project", first)).json.agent,
		).toMatchObject({ model, running: false });

		const cliPrompt = await run(
			"agent",
			"prompt",
			"Review again",
			"--model",
			model,
			"--project",
			first,
		);
		expect(cliPrompt.code, cliPrompt.stderr || cliPrompt.stdout).toBe(0);
		expect(cliPrompt.json.agent.messages).toHaveLength(2);
		expect(prompt.mock.calls[2]?.[2]).toBe(prompt.mock.calls[0]?.[2]);
		expect(
			(await run("agent", "cancel", "--project", first)).json.agent,
		).toMatchObject({
			model,
			running: false,
			actions: [
				{ id: "fake-tool-1", tool: "project_inspect", status: "failed" },
			],
		});
		expect(
			(
				await local(
					`${base}/prompt`,
					JSON.stringify({ text: "Inherit", model: null }),
				)
			).status,
		).toBe(200);
		await run("agent", "cancel", "--project", first);
		expect(
			(
				await run(
					"agent",
					"prompt",
					"Use workspace choice",
					"--use-default",
					"--project",
					first,
				)
			).code,
		).toBe(0);
		expect(prompt.mock.calls.at(-1)?.[1].model).toBeNull();
		// the third argument withdraws the approval of a turn that carried this request on (#2725)
		expect(cancel).toHaveBeenCalledWith(id, "default", expect.any(Function));
	} finally {
		await daemon?.stop();
		listModels.mockRestore();
		save.mockRestore();
		running.mockRestore();
		Object.defineProperty(PiAgentHost.prototype, "runningCount", count);
		read.mockRestore();
		prompt.mockRestore();
		cancel.mockRestore();
		listProviders.mockRestore();
		registerProvider.mockRestore();
		removeProvider.mockRestore();
		cleanup(root);
	}
}, 30_000);
