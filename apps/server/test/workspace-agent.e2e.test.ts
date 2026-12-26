import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";

const root = join(import.meta.dir, "../../..");
const origin = "https://fishcut.example.ts.net";
const workspace = "/api/agent/workspace";

function reply(
	step: number,
	name?: string,
	args: object = {},
	text = "Project ready.",
) {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const output = name
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${step}`,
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

test("workspace CLI and HTTP share isolated planning turns, a scoped local skill, one project handoff and the request carried on in that project", async () => {
	const dir = mkdtempSync("/tmp/fc-workspace-");
	const data = join(dir, "data");
	const pi = join(dir, "pi");
	const socket = join(dir, "daemon.sock");
	const skill = join(data, "skills", "story");
	mkdirSync(pi);
	mkdirSync(skill, { recursive: true });
	writeFileSync(
		join(skill, "SKILL.md"),
		"---\nname: story\ndescription: Story catalog marker\n---\nStory body marker",
	);
	const waiting = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	// the turn that carries the request on in the created project (#2241)
	const carried = Promise.withResolvers<void>();
	const carryOn = Promise.withResolvers<void>();
	// the terminal chat's own project turn, held until Ctrl+C stops it
	const terminalReached = Promise.withResolvers<void>();
	let projectStep = 0;
	let step = 0;
	// what `fishcut_cli` answered the start window's conversation
	const reports: Record<string, unknown>[] = [];
	let failure: unknown;
	const model = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			try {
				expect(new URL(req.url).pathname).toBe("/v1/chat/completions");
				const { tools, messages } = await req.json();
				const names: string[] = tools
					.map((t: { function: { name: string } }) => t.function.name)
					.sort();
				const context = JSON.stringify(messages);
				if (names.includes("project_inspect")) {
					// Only the project tools, the request once and Fishcut's own notice, not a second user message.
					expect(names).toContain("fishcut_cli");
					expect(names).not.toContain("project_create");
					const terminal = context.includes("Terminal video");
					expect(
						context.split(
							terminal ? "Terminal video" : "Use @story and make a project",
						),
					).toHaveLength(2);
					expect(context).toContain("not typed by the user");
					if (terminal) {
						terminalReached.resolve();
						// never answered: the daemon closes this request when the turn is cancelled
						return await new Promise<Response>(() => {});
					}
					expect(context).toContain("Story body marker");
					if (++projectStep === 1) {
						carried.resolve();
						await carryOn.promise;
						return reply(step, "project_inspect");
					}
					expect(messages.at(-1).role).toBe("tool");
					return reply(0, undefined, {}, "Continued in the project.");
				}
				expect(names).toEqual([
					"bash",
					"bash_background",
					"bash_status",
					"bash_stop",
					"edit",
					"find",
					"fishcut_cli",
					"fishcut_guide",
					"grep",
					"ls",
					"project_create",
					"read",
					"subagent_run",
					"write",
				]);
				// 지표 asked about with no video open (#2685): the CLI runs without a project, and only what needs none
				if (context.includes("How did my videos do")) {
					expect(context).toContain("read it with fishcut_cli");
					const last = messages.at(-1);
					if (last.role !== "tool")
						return reply(80, "fishcut_cli", {
							argv: ["publish", "report"],
						});
					const result = JSON.parse(last.content);
					if (!reports.length) {
						reports.push(result);
						return reply(81, "fishcut_cli", { argv: ["show"] });
					}
					reports.push(result);
					return reply(0);
				}
				if (context.includes("Terminal question")) return reply(0);
				if (context.includes("Terminal video"))
					return messages.at(-1).role === "tool"
						? reply(0, undefined, {}, "Terminal project made.")
						: reply(90, "project_create", { name: "Terminal" });
				if (context.includes("Hold this turn")) {
					waiting.resolve();
					await release.promise;
					return reply(0);
				}
				expect(context).not.toContain("Hold this turn");
				expect(context).toContain("Story catalog marker");
				const last = messages.at(-1);
				if (++step === 1) {
					expect(context).toContain("Story body marker");
					return reply(step, "fishcut_guide", { skill: "story" });
				}
				expect(last.role).toBe("tool");
				const result = JSON.parse(last.content);
				expect(result.ok).toBe(true);
				if (step === 2) {
					expect(result.content).toContain("Story body marker");
					return reply(step, "project_create", { name: "Story" });
				}
				expect(typeof result.project_id).toBe("string");
				return reply(step);
			} catch (error) {
				failure = error;
				waiting.resolve();
				carried.resolve();
				terminalReached.resolve();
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
					models: [{ id: "fixture" }, { id: "fixture-2" }],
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
		[
			process.execPath,
			"apps/server/main.ts",
			"--socket",
			socket,
			"--public-url",
			origin,
		],
		{ cwd: root, env, stdout: "ignore", stderr: "inherit" },
	);
	async function cli(...args: string[]) {
		const p = Bun.spawn(
			[process.execPath, "apps/cli/main.ts", ...args, "--json"],
			{ cwd: root, env, stdout: "pipe", stderr: "pipe" },
		);
		const [out, err, code] = await Promise.all([
			new Response(p.stdout).text(),
			new Response(p.stderr).text(),
			p.exited,
		]);
		if (code) throw Error(out + err);
		return JSON.parse(out);
	}
	try {
		const file = join(data, "daemon.json");
		for (
			let i = 0;
			i < 250 && !(await Bun.file(file).exists()) && daemon.exitCode === null;
			i++
		)
			await Bun.sleep(40);
		const { url, token } = await Bun.file(file).json();
		async function api(
			path: string,
			body?: object,
			status = 200,
			remote = false,
		) {
			const res = await fetch(url + path, {
				method: body ? "POST" : "GET",
				headers: {
					"content-type": "application/json",
					...(remote
						? { host: new URL(origin).host, origin }
						: { authorization: `Bearer ${token}` }),
				},
				body: body && JSON.stringify(body),
			});
			const text = await res.text();
			if (!text) throw Error(`empty ${path} response: ${res.status}`);
			const value = JSON.parse(text);
			if (res.status !== status)
				throw Error(`${path}: ${res.status} ${JSON.stringify(value)}`);
			if (remote) expect(value.error.code).toBe("remote_route_forbidden");
			return value;
		}
		for (const suffix of ["", "/conversations", "/prompt", "/cancel"])
			await api(workspace + suffix, suffix ? {} : undefined, 403, true);
		await api(`${workspace}/conversations`, undefined, 403, true);
		const [a, b] = await Promise.all([
			api(`${workspace}/conversations`, {}),
			cli("agent", "new", "--workspace"),
		]);
		const first = a.agent.conversation_id;
		const second = b.agent.conversation_id;
		expect(typeof first).toBe("string");
		expect(typeof second).toBe("string");
		expect(first).not.toBe(second);
		const scope = (id: string) => `?conversation=${encodeURIComponent(id)}`;
		const sending = await api(`${workspace}/prompt${scope(first)}`, {
			text: "Hold this turn",
			model: "local/fixture",
		});
		expect(sending.agent.running).toBe(true);
		await Promise.race([
			waiting.promise,
			Bun.sleep(5000).then(() => {
				throw Error("model not reached");
			}),
		]);
		if (failure) throw failure;
		await api(`${workspace}/cancel${scope(second)}`, {}, 409);
		await api(
			`${workspace}/prompt${scope(second)}`,
			{ text: "Overlapping turn" },
			409,
		);
		const stopped = await api(`${workspace}/cancel${scope(first)}`, {});
		release.resolve();
		expect(stopped.agent.running).toBe(false);
		expect((await api("/api/projects")).projects).toHaveLength(0);
		// Start the actual interactive entry, not a one-shot agent subcommand.
		expect((await api("/api/agent/models")).model).toBeNull();
		let chose = false;
		let output = "";
		let sent = false;
		let exiting = false;
		const terminal = Bun.spawn([join(root, "fishcut")], {
			cwd: root,
			env,
			terminal: {
				data(tty, chunk) {
					output += Buffer.from(chunk).toString("utf8");
					if (!chose && output.includes("model>")) {
						chose = true;
						tty.write("local/fixture\r");
					}
					if (!sent && output.includes("fishcut>")) {
						sent = true;
						tty.write("Terminal question\r");
					}
					if (
						!exiting &&
						output.includes("Project ready.") &&
						output.lastIndexOf("fishcut>") > output.indexOf("Project ready.")
					) {
						exiting = true;
						tty.write("/exit\r");
					}
				},
			},
		});
		const timer = setTimeout(() => terminal.kill("SIGKILL"), 12000);
		try {
			const code = await terminal.exited;
			expect(chose, output).toBe(true);
			expect(code, output).toBe(0);
			expect((await api("/api/agent/models")).model).toBeNull();
			expect(exiting).toBe(true);
			expect((await api("/api/projects")).projects).toHaveLength(0);
		} finally {
			clearTimeout(timer);
			terminal.terminal?.close();
		}
		const asking = (await cli("agent", "new", "--workspace")).agent
			.conversation_id as string;
		await cli(
			"agent",
			"prompt",
			"How did my videos do",
			"--workspace",
			"--conversation",
			asking,
			"--model",
			"local/fixture",
		);
		const answered = Date.now() + 12000;
		while ((await api(workspace + scope(asking))).agent.running) {
			if (Date.now() > answered) break;
			await Bun.sleep(40);
		}
		if (failure) throw failure;
		expect(reports).toMatchObject([
			{ ok: true, period_days: "all", videos: { total: 0, shown: 0 } },
			{ ok: false, code: "project_required" },
		]);
		const prompt = "Use @story and make a project";
		const args = ["--workspace", "--conversation", second];
		const started = await cli(
			"agent",
			"prompt",
			prompt,
			...args,
			"--model",
			"local/fixture",
		);
		expect(started.agent.conversation_id).toBe(second);
		let end: PiAgentState;
		const until = Date.now() + 12000;
		do {
			end = (await api(workspace + scope(second))).agent;
			if (failure) throw failure;
			if (!end.running) break;
			await Bun.sleep(40);
		} while (Date.now() < until);
		expect(end.running).toBe(false);
		expect(end.error).toBeNull();
		expect(step).toBe(3);
		expect(end.messages).toEqual([
			{ role: "user", text: prompt, skills_read: ["story"], steps: 2 },
			{ role: "assistant", text: "Project ready." },
		]);
		const history = await cli("agent", "history", "--workspace");
		expect(history.conversations).toContainEqual(
			expect.objectContaining({ id: second }),
		);
		const status = await cli("agent", "status", ...args);
		expect(status.agent.created_project_id).toBe(end.created_project_id);
		const { projects } = await api("/api/projects");
		expect(projects).toHaveLength(1);
		expect(projects[0].name).toBe("Story");
		expect(projects[0].id).toBe(end.created_project_id);
		// The daemon, not a client, starts the project turn; it is already running when the workspace turn is over.
		await Promise.race([
			carried.promise,
			Bun.sleep(5000).then(() => {
				throw Error("project turn not reached");
			}),
		]);
		if (failure) throw failure;
		const carrying = await cli(
			"--project",
			projects[0].path,
			"agent",
			"status",
		);
		expect(carrying.agent.running).toBe(true);
		expect(carrying.agent.created_project_id).toBeUndefined();
		// the person's sentence appears once and nothing is shown as typed by the person; the count of tool runs starts
		// over in the project
		const asked: PiAgentState["messages"][number] = {
			role: "user",
			text: prompt,
			skills_read: ["story"],
		};
		expect(carrying.agent.messages).toEqual([
			asked,
			{ role: "assistant", text: "Project ready." },
		]);
		carryOn.resolve();
		let project: { agent: PiAgentState };
		const carriedUntil = Date.now() + 12000;
		do {
			project = await cli("--project", projects[0].path, "agent", "status");
			if (failure) throw failure;
			if (!project.agent.running) break;
			await Bun.sleep(40);
		} while (Date.now() < carriedUntil);
		expect(project.agent.running).toBe(false);
		expect(project.agent.error).toBeNull();
		expect(projectStep).toBe(2);
		expect(project.agent.messages).toEqual([
			{ ...asked, steps: 1 },
			{ role: "assistant", text: "Project ready." },
			{ role: "assistant", text: "Continued in the project." },
		]);
		await api(`${workspace}/prompt${scope(second)}`, { text: "Repeat" }, 409);
		expect((await api("/api/projects")).projects).toHaveLength(1);
		// The terminal chat keeps following after it moves to the created project, and Ctrl+C then stops that
		// project turn (#2241).
		let screen = "";
		let picked = false;
		let typed = false;
		const chat = Bun.spawn([join(root, "fishcut")], {
			cwd: root,
			env,
			terminal: {
				data(tty, chunk) {
					screen += Buffer.from(chunk).toString("utf8");
					if (!picked && screen.includes("model>")) {
						picked = true;
						tty.write("local/fixture\r");
					}
					if (!typed && screen.includes("fishcut>")) {
						typed = true;
						tty.write("Terminal video\r");
					}
				},
			},
		});
		const kill = setTimeout(() => chat.kill("SIGKILL"), 25000);
		const prompts = () => screen.split("fishcut>").length - 1;
		const wait = async (done: () => boolean, what: string) => {
			const limit = Date.now() + 10000;
			while (!done()) {
				if (failure) throw failure;
				if (Date.now() > limit) throw Error(`${what}: ${screen}`);
				await Bun.sleep(40);
			}
		};
		try {
			await Promise.race([
				terminalReached.promise,
				Bun.sleep(10000).then(() => {
					throw Error(`terminal project turn not reached: ${screen}`);
				}),
			]);
			if (failure) throw failure;
			await wait(() => screen.includes("Terminal project made."), "workspace");
			await wait(() => screen.includes("프로젝트 "), "project switch");
			// still following the project turn: the input line is not back
			expect(prompts()).toBe(1);
			const terminal = (await api("/api/projects")).projects.find(
				(p: { name: string }) => p.name === "Terminal",
			);
			expect(
				(await cli("--project", terminal.path, "agent", "status")).agent
					.running,
			).toBe(true);
			chat.terminal?.write("\x03");
			await wait(() => prompts() === 2, "prompt after Ctrl+C");
			const stopped = await cli("--project", terminal.path, "agent", "status");
			expect(stopped.agent.running).toBe(false);
			expect(stopped.agent.error).toBeNull();
			expect(stopped.agent.messages).toEqual([
				{ role: "user", text: "Terminal video" },
				{ role: "assistant", text: "Terminal project made." },
			]);
			chat.terminal?.write("/exit\r");
			expect(await chat.exited, screen).toBe(0);
		} finally {
			clearTimeout(kill);
			chat.terminal?.close();
		}
	} finally {
		release.resolve();
		carryOn.resolve();
		daemon.kill("SIGTERM");
		await daemon.exited;
		model.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}, 70000);
