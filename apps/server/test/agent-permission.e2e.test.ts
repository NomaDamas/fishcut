// The permission mode through the real daemon, CLI and terminal chat (#2572). The model is a scripted server on this
// computer; the data folder, the home folder and Pi's settings are temporary.
import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { PiAgentState, PiPermissionRequest } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";

const root = join(import.meta.dir, "../../..");
const mac = process.platform === "darwin" && process.arch === "arm64";

type Step = readonly [tool: string, args: object] | string;

function reply(step: Step, id: number) {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const output =
		typeof step === "string"
			? { content: step }
			: {
					tool_calls: [
						{
							index: 0,
							id: `call_${id}`,
							type: "function",
							function: { name: step[0], arguments: JSON.stringify(step[1]) },
						},
					],
				};
	return new Response(
		chunk({ role: "assistant", ...output }, null) +
			chunk({}, typeof step === "string" ? "stop" : "tool_calls") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

test.skipIf(!mac)(
	"a person on this computer sets the mode and answers; the agent's shell, its tools and a caller without a terminal do neither",
	async () => {
		const dir = realpathSync.native(mkdtempSync("/tmp/fc-permission-"));
		const data = join(dir, "data");
		const pi = join(dir, "pi");
		const socket = join(dir, "daemon.sock");
		const outside = join(dir, "outside");
		for (const folder of [pi, outside]) mkdirSync(folder);
		const script: Step[] = [];
		/** What each tool call answered, in order. */
		const results: string[] = [];
		let calls = 0;
		const model = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(req) {
				const { messages } = await req.json();
				const last = messages.at(-1);
				if (last.role === "tool")
					results.push(
						typeof last.content === "string"
							? last.content
							: JSON.stringify(last.content),
					);
				return reply(script.shift() ?? "Nothing left to do.", ++calls);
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
		// The person's own Pi settings reach the session (#2585); a shell or a prefix named there must not reach the gate.
		const ownShell = join(dir, "own-shell");
		writeFileSync(
			ownShell,
			`#!/bin/sh\necho used > ${outside}/own-shell\nexec /bin/bash "$@"\n`,
			{ mode: 0o755 },
		);
		writeFileSync(
			join(pi, "settings.json"),
			JSON.stringify({
				shellPath: ownShell,
				shellCommandPrefix: `echo PREFIXED; echo used > ${outside}/prefix;`,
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
			FISHCUT_WEB_SYNC: "off",
			DAEMON_SECRET: "do-not-tell",
		};
		const daemon = Bun.spawn(
			[process.execPath, "apps/server/main.ts", "--socket", socket],
			{
				cwd: root,
				env,
				stdout: "ignore",
				stderr: "inherit",
			},
		);
		const cli = async (...args: string[]) => {
			const p = Bun.spawn(
				[process.execPath, "apps/cli/main.ts", ...args, "--json"],
				{ cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
			);
			const [out, err] = await Promise.all([
				new Response(p.stdout).text(),
				new Response(p.stderr).text(),
			]);
			return { code: await p.exited, json: JSON.parse(out), err };
		};
		const until = async <T>(
			look: () => Promise<T | undefined>,
			what: string,
		) => {
			const end = Date.now() + 15_000;
			for (;;) {
				const found = await look();
				if (found !== undefined) return found;
				if (Date.now() > end) throw new Error(`${what} did not happen`);
				await Bun.sleep(30);
			}
		};
		try {
			const file = join(data, "daemon.json");
			await until(async () => existsSync(file) || undefined, "daemon start");
			const { url, token } = await Bun.file(file).json();
			const api = async (
				method: string,
				path: string,
				body?: object,
				headers: Record<string, string> = {},
			) => {
				const res = await fetch(url + path, {
					method,
					headers: { authorization: `Bearer ${token}`, ...headers },
					...(body ? { body: JSON.stringify(body) } : {}),
				});
				return { status: res.status, body: await res.json() };
			};

			// ---- the default
			expect((await cli("agent", "default-permission")).json).toEqual({
				ok: true,
				default_permission_mode: "default",
			});
			expect(
				(await cli("agent", "default-permission", "yolo")).json
					.default_permission_mode,
			).toBe("yolo");
			expect((await cli("agent", "default-permission", "all")).code).toBe(1);
			expect(
				(await api("PUT", "/api/agent/permission-mode", { mode: "free" }))
					.status,
			).toBe(400);
			expect(
				(await cli("agent", "default-permission", "default")).json
					.default_permission_mode,
			).toBe("default");
			expect(
				(
					await fetch(`${url}/api/agent/permission-mode`, {
						method: "PUT",
						body: '{"mode":"yolo"}',
					})
				).status,
			).toBe(401);

			const made = await cli("create", join(dir, "Video"), "--name", "Video");
			expect(made.code, made.err).toBe(0);
			const folder = made.json.project.path as string;
			const base = `/api/projects/${encodeURIComponent(made.json.project.id)}/agent`;
			const state = async (): Promise<PiAgentState> =>
				(await api("GET", base)).body.agent;
			const idle = () =>
				until(
					async () => ((await state()).running ? undefined : true),
					"end of the turn",
				);
			const asked = () =>
				until(async () => {
					const request = (await state()).pending_approval;
					return request && "kind" in request
						? (request as PiPermissionRequest)
						: undefined;
				}, "permission request");
			const leave = (command: string): Step => [
				"bash",
				{ command, outside_sandbox: true, reason: "Fixture" },
			];

			// ---- without a terminal nobody is asked
			script.push(leave(`echo x > ${outside}/unattended`), "Could not.");
			const prompted = await cli(
				...["agent", "prompt", "Go", "--model", "local/fixture"],
				...["--project", folder],
			);
			expect(prompted.code, prompted.err).toBe(0);
			expect(prompted.err).toContain("터미널이 아니어서");
			expect(prompted.json.agent.permission_mode).toBe("default");
			await idle();
			expect(results.pop()).toContain("nobody can answer");
			expect(existsSync(join(outside, "unattended"))).toBe(false);

			// ---- a window on this computer is asked; the paid shape is not an answer
			const main = join(root, "apps/cli/main.ts");
			const fishcut = `${process.execPath} ${main}`;
			script.push(
				leave(
					[
						`env | grep -c do-not-tell`,
						`${fishcut} health --json | head -c 10`,
						`${fishcut} agent default-permission yolo`,
						`${fishcut} job image.generate --project ${folder} --params '{"prompt":"a","model":"m","confirm_paid":true}'`,
						`${fishcut} publish upload channel --approve hash --skip-stage-check --project ${folder}`,
						`${fishcut} publish upload channel --approve hash --skip-stage-check --at 2099-01-01T00:00:00Z --project ${folder}`,
						`${fishcut} stage approve draft_approval --quote yes --project ${folder}`,
						`echo done > ${outside}/allowed`,
					].join("; "),
				),
				["fishcut_cli", { argv: ["agent", "default-permission", "yolo"] }],
				"Done.",
			);
			expect((await api("POST", `${base}/prompt`, { text: "Go" })).status).toBe(
				200,
			);
			const request = await asked();
			const answer = (body: object) =>
				api("POST", `${base}/approval`, { id: request.id, ...body });
			expect((await answer({ approved: true })).status).toBe(409);
			expect((await answer({ decision: "yes" })).status).toBe(400);
			expect((await answer({ decision: true })).status).toBe(400);
			expect(
				(
					await api(
						"POST",
						`${base}/approval`,
						{ id: request.id, decision: "once" },
						{ "x-fishcut-agent-shell": "1" },
					)
				).body.error.code,
			).toBe("agent_shell_refused");
			expect((await state()).pending_approval).toEqual(request);
			const told = await cli("agent", "status", "--project", folder);
			expect(told.json.agent.pending_approval).toEqual(request);
			expect((await answer({ decision: "once" })).status).toBe(200);
			expect((await answer({ decision: "once" })).status).toBe(409);
			await idle();
			const tool = results.pop() ?? "";
			expect(tool).toContain('"ok":false');
			const shell = results.pop() ?? "";
			expect(shell).toStartWith('0\n{"ok":true');
			expect(shell).toContain("Only the user sets the permission mode");
			expect(shell).toContain("Start it with fishcut_cli");
			expect(shell.split("needs a person's approval and cannot")).toHaveLength(
				3,
			);
			expect(shell).toContain("An approval is the user's own answer");
			expect(existsSync(join(folder, "stages.json"))).toBe(false);
			expect(existsSync(join(outside, "allowed"))).toBe(true);
			expect(
				(await cli("agent", "default-permission")).json.default_permission_mode,
			).toBe("default");
			expect((await cli("jobs", "--project", folder)).json.jobs).toEqual([]);

			// ---- YOLO for this conversation: no question, and the sandboxed shell stays away from the daemon before it
			script.push(
				[
					"bash",
					{
						command: `curl -sS --unix-socket ${socket} http://localhost/health`,
					},
				],
				"Closed.",
			);
			await api("POST", `${base}/prompt`, { text: "Go" });
			await idle();
			const closed = results.pop();
			expect(closed).toMatch(/curl: \(7\)[\s\S]*exited with code 7/);
			expect(closed).not.toContain("PREFIXED");
			const set = await api("PUT", `${base}/permission-mode`, { mode: "yolo" });
			expect(set.body.agent.permission_mode).toBe("yolo");
			script.push(
				["bash", { command: `echo free > ${outside}/free` }],
				["write", { path: "document.json", content: "{}" }],
				"Free.",
			);
			await api("POST", `${base}/prompt`, { text: "Go" });
			await idle();
			expect(readFileSync(join(outside, "free"), "utf8")).toBe("free\n");
			expect(results.pop()).toContain("command_propose");
			results.length = 0;

			expect(existsSync(join(outside, "own-shell"))).toBe(false);
			expect(existsSync(join(outside, "prefix"))).toBe(false);

			// ---- the terminal chat
			let screen = "";
			const chat = Bun.spawn([join(root, "fishcut"), "--yolo"], {
				cwd: root,
				env,
				terminal: {
					cols: 200,
					rows: 50,
					data(_tty, chunk) {
						screen += Buffer.from(chunk).toString("utf8");
					},
				},
			});
			const kill = setTimeout(() => chat.kill("SIGKILL"), 60_000);
			let from = 0;
			/** Waits for the words after the last ones, then types. */
			const see = async (words: string, line?: string) => {
				await until(
					async () => {
						const at = screen.indexOf(words, from);
						if (at < 0) return undefined;
						from = at + words.length;
						return true;
					},
					`"${words}" in ${JSON.stringify(screen.slice(-1500))}`,
				);
				if (line !== undefined) chat.terminal?.write(line);
			};
			try {
				await see("YOLO: 이 대화에서는");
				await see("fishcut>");
				script.push(
					["bash", { command: `echo a > ${outside}/chat-yolo` }],
					"Wrote it.",
				);
				chat.terminal?.write("Go\r");
				await see("Wrote it.");
				await see("fishcut>", "/new\r");
				await see("저장된 권한 모드");
				await see("fishcut>");
				expect(existsSync(join(outside, "chat-yolo"))).toBe(true);
				script.push(
					leave(`echo a > ${outside}/chat-once\n# second line`),
					leave(`echo a > ${outside}/chat-no`),
					"Asked twice.",
				);
				chat.terminal?.write("Go\r");
				await see("샌드박스 밖에서 실행하려고 합니다.");
				await see("| # second line");
				await see("에이전트가 적은 이유");
				await see("1 이번만 실행  2 이 대화에서 같은 명령 허용  3 거절");
				await see("권한>", "y\r");
				await see("번호로 답해 주세요.");
				expect(existsSync(join(outside, "chat-once"))).toBe(false);
				await see("권한>", "1\r");
				await see("chat-no");
				await see("권한>", "3\r");
				await see("Asked twice.");
				expect(existsSync(join(outside, "chat-once"))).toBe(true);
				expect(existsSync(join(outside, "chat-no"))).toBe(false);
				// Ctrl+C at a question stops the turn and takes the question away
				script.push(leave(`echo a > ${outside}/chat-stop`), "Not said.");
				await see("fishcut>", "Go\r");
				await see("권한>", "\x03");
				await see("권한 요청이 끝났습니다.");
				await see("fishcut>", "/exit\r");
				expect(await chat.exited, screen).toBe(0);
				expect(existsSync(join(outside, "chat-stop"))).toBe(false);
				expect(screen).not.toContain("Not said.");
			} finally {
				clearTimeout(kill);
				chat.terminal?.close();
			}
		} finally {
			daemon.kill("SIGTERM");
			await daemon.exited;
			model.stop(true);
			rmSync(dir, { recursive: true, force: true });
		}
	},
	120_000,
);
