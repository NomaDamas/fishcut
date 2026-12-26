import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";

// #2241: the turn that carries a workspace request on in the created project gets the tools, approvals and stage
// gates of a local prompt in that project, and a stop sent to the workspace conversation reaches it.
// #2284: the workspace agent reads skills and runs tools, so on this address only this computer's window may use it
// (#2266; an allowed tailnet device has its own rows on the remote address, #2520). A request that came through a proxy
// on the loopback Host is refused there and keeps only the gated commands of a project prompt.
const root = join(import.meta.dir, "../../..");
const workspace = "/api/agent/workspace";

function reply(name?: string, args: object = {}, text = "Done.") {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const output = name
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${name}`,
						type: "function",
						function: { name, arguments: JSON.stringify(args) },
					},
				],
			}
		: { content: text };
	return new Response(
		chunk({ role: "assistant", ...output }, null) +
			chunk({}, name ? "tool_calls" : "stop") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

interface Seen {
	kind: "continuation" | "direct";
	caller: string;
	names: string[];
	help: string;
}

test("the continuation turn has the tools of a direct local prompt for each caller, and a workspace stop reaches it", async () => {
	const dir = mkdtempSync("/tmp/fc-continuation-");
	const data = join(dir, "data");
	const pi = join(dir, "pi");
	const socket = join(dir, "daemon.sock");
	mkdirSync(pi);
	const seen: Seen[] = [];
	const held = Promise.withResolvers<void>();
	let failure: unknown;
	const model = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			try {
				const { tools, messages } = await req.json();
				const names: string[] = tools
					.map((t: { function: { name: string } }) => t.function.name)
					.sort();
				const context = JSON.stringify(messages);
				const last = messages.at(-1);
				if (names.includes("project_create")) {
					if (last.role === "tool") return reply(undefined, {}, "Created.");
					return reply("project_create", {
						name: context.match(/name-([a-z]+)/)?.[1] ?? "x",
					});
				}
				expect(names).toContain("project_inspect");
				if (context.includes("hold-project")) {
					held.resolve();
					// never answered: the daemon closes this request when the turn is cancelled
					return await new Promise<Response>(() => {});
				}
				if (last.role !== "tool") return reply("fishcut_cli", { argv: [] });
				// the turn's own input is the last user-role message: Fishcut's notice, or the person's prompt
				const input = JSON.stringify(
					messages.findLast((m: { role: string }) => m.role === "user"),
				);
				// a direct prompt names its caller; the continuation's notice does not, so its request's name is used
				const caller =
					input.match(/callerid_([a-z]+)/)?.[1] ??
					context.match(/callerid_([a-z]+)/)?.[1] ??
					"?";
				seen.push({
					kind: input.includes("not typed by the user")
						? "continuation"
						: "direct",
					caller,
					names,
					help: String(last.content),
				});
				return reply();
			} catch (error) {
				failure = error;
				held.resolve();
				return new Response("fixture stopped", { status: 400 });
			}
		},
	});
	writeFileSync(
		join(pi, "models.json"),
		JSON.stringify({
			providers: {
				local: {
					baseUrl: `${model.url.origin}/v1`,
					api: "openai-completions",
					apiKey: "fixture",
					models: [{ id: "fixture" }],
				},
			},
		}),
	);
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		TMPDIR: dir,
		FISHCUT_DATA_DIR: data,
		FISHCUT_SOCKET: socket,
		PI_OFFLINE: "1",
		PI_CODING_AGENT_DIR: pi,
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_FFMPEG_CACHE: ffmpegCache(),
		FISHCUT_BUILD_STAMP: process.env.FISHCUT_BUILD_STAMP,
	};
	const daemon = Bun.spawn(
		[process.execPath, "apps/server/main.ts", "--socket", socket],
		{ cwd: root, env, stdout: "ignore", stderr: "inherit" },
	);
	try {
		const file = join(data, "daemon.json");
		for (
			let i = 0;
			i < 250 && !(await Bun.file(file).exists()) && daemon.exitCode === null;
			i++
		)
			await Bun.sleep(40);
		const { url, token } = await Bun.file(file).json();
		// A window on this computer, and a request that came through a proxy on the loopback Host: it is not remote
		// but it is not this computer either, so it has no workspace agent and never gets the 3D stage commands.
		const callers = {
			window: {} as Record<string, string>,
			proxy: { "x-forwarded-for": "203.0.113.9" },
		};
		const send = async (
			caller: keyof typeof callers,
			path: string,
			body?: object,
		) => {
			const res = await fetch(url + path, {
				method: body ? "POST" : "GET",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${token}`,
					...callers[caller],
				},
				body: body && JSON.stringify(body),
			});
			return { status: res.status, value: JSON.parse(await res.text()) };
		};
		const call = async (
			caller: keyof typeof callers,
			path: string,
			body?: object,
		) => {
			const { status, value } = await send(caller, path, body);
			if (status !== 200)
				throw Error(`${path}: ${status} ${JSON.stringify(value)}`);
			return value.agent as PiAgentState;
		};
		const settle = async (read: () => Promise<PiAgentState>) => {
			const until = Date.now() + 15000;
			for (;;) {
				const state = await read();
				if (failure) throw failure;
				if (!state.running) return state;
				if (Date.now() > until) throw Error("turn did not finish");
				await Bun.sleep(40);
			}
		};
		const scope = (id: string) => `?conversation=${encodeURIComponent(id)}`;
		const start = async (caller: keyof typeof callers, text: string) => {
			const conversation = (
				await call(caller, `${workspace}/conversations`, {})
			).conversation_id as string;
			await call(caller, `${workspace}/prompt${scope(conversation)}`, {
				text,
				model: "local/fixture",
			});
			return conversation;
		};

		// the window sends the request to the workspace and then a prompt straight to the project
		const conversation = await start(
			"window",
			"make a video name-window callerid_window",
		);
		const ended = await settle(() =>
			call("window", `${workspace}${scope(conversation)}`),
		);
		const id = ended.created_project_id as string;
		expect(id).toBeTruthy();
		await settle(() => call("window", `/api/projects/${id}/agent`));
		const promptDirect = async (caller: keyof typeof callers) => {
			await call(caller, `/api/projects/${id}/agent/prompt`, {
				text: `direct callerid_${caller}`,
				model: "local/fixture",
			});
			await settle(() => call(caller, `/api/projects/${id}/agent`));
		};
		await promptDirect("window");
		// the proxied caller has no workspace agent: not to read, create, prompt or stop it, and it creates nothing
		for (const [path, body] of [
			[workspace, undefined],
			[`${workspace}/conversations`, {}],
			[`${workspace}/prompt${scope(conversation)}`, { text: "x" }],
			[`${workspace}/cancel${scope(conversation)}`, {}],
		] as const) {
			const refused = await send("proxy", path, body);
			expect({
				path,
				status: refused.status,
				code: refused.value.error.code,
			}).toEqual({ path, status: 403, code: "remote_route_forbidden" });
		}
		// it still prompts a project, with the gated command set of a caller that is not this computer
		await promptDirect("proxy");
		const pick = (kind: Seen["kind"], caller: string) => {
			const found = seen.find((s) => s.kind === kind && s.caller === caller);
			if (!found)
				throw Error(
					`no ${kind} turn for ${caller}: ${JSON.stringify(seen.map((s) => [s.kind, s.caller, s.names.length, s.help.slice(0, 80)]))}`,
				);
			return found;
		};
		const carried = pick("continuation", "window");
		const direct = pick("direct", "window");
		expect(carried.names).toEqual(direct.names);
		expect(carried.names).not.toContain("project_create");
		expect(carried.help).toBe(direct.help);
		// the gate is real: the window sees more commands than the proxied caller
		expect(direct.help).not.toBe(pick("direct", "proxy").help);
		expect(pick("direct", "proxy").names).not.toContain("project_create");

		// a stop sent to the workspace conversation after the project turn began reaches that turn
		const stopping = await start("window", "hold-project name-held");
		const finished = await settle(() =>
			call("window", `${workspace}${scope(stopping)}`),
		);
		const held_id = finished.created_project_id as string;
		await Promise.race([
			held.promise,
			Bun.sleep(8000).then(() => {
				throw Error("project turn not reached");
			}),
		]);
		if (failure) throw failure;
		expect(
			(await call("window", `/api/projects/${held_id}/agent`)).running,
		).toBe(true);
		const stopped = await call(
			"window",
			`${workspace}/cancel${scope(stopping)}`,
			{},
		);
		expect(stopped.running).toBe(false);
		const project = await call("window", `/api/projects/${held_id}/agent`);
		expect(project.running).toBe(false);
		expect(project.error).toBeNull();
	} finally {
		daemon.kill("SIGTERM");
		await daemon.exited;
		model.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}, 70000);
