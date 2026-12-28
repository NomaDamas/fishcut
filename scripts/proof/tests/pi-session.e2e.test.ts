import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const names = [
	"project_inspect",
	"media_search",
	"timeline_inspect",
	"timeline_plan",
	"command_propose",
	"command_apply",
	"undo",
];
/** What a turn from this computer gets besides the project tools (#2565, #2585, apps/server/README.md). */
const localTools = [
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
	"read",
	"reference_answer",
	"reference_look",
	"reference_questions",
	"subagent_review",
	"subagent_run",
	"write",
];
const command = { type: "document.set_name", params: { name: "Edited by Pi" } };
const root = join(import.meta.dir, "../../..");

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
	const end = Date.now() + 25_000;
	while (Date.now() < end) {
		const value = await read();
		if (ready(value)) return value;
		await delay(50);
	}
	throw Error("Timed out waiting for private Fishcut daemon");
}

test("embedded Pi edits and undoes through the daemon, then restores its conversation", async () => {
	const dir = mkdtempSync("/tmp/fishcut-pi-");
	const piDir = join(dir, "pi");
	mkdirSync(piDir);
	const data = join(dir, "data");
	const socket = join(dir, "daemon.sock");
	const project = join(dir, "project");
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		TMPDIR: dir,
		PI_CODING_AGENT_DIR: piDir,
		FISHCUT_DATA_DIR: data,
		FISHCUT_SOCKET: socket,
		PI_OFFLINE: "1",
	};
	let step = 0;
	let issue: unknown;
	let revision = 0;
	let proposal = "";
	let base = "";
	let url = "";
	let token = "";
	async function api(path: string, body?: object) {
		const res = await fetch(url + path, {
			method: body ? "POST" : "GET",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: body && JSON.stringify(body),
		});
		if (!res.ok) throw Error(`Fishcut ${res.status}: ${await res.text()}`);
		return res.json();
	}
	const model = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			try {
				const input = await req.json();
				expect(new URL(req.url).pathname).toBe("/v1/chat/completions");
				expect(input.model).toBe("editor");
				expect(input.stream).toBe(true);
				expect(
					input.tools
						.map((t: { function: { name: string } }) => t.function.name)
						.sort(),
				).toEqual([...names, ...localTools].sort());
				if (step > 0) {
					const message = input.messages.at(-1);
					expect(message.role).toBe("tool");
					const result = JSON.parse(message.content);
					expect(result.ok).toBe(true);
					if (typeof result.revision === "number") revision = result.revision;
					if (result.proposal_id) proposal = result.proposal_id;
					const snapshot = await api(base);
					expect(snapshot.doc.name).toBe(
						step === 6 ? "Edited by Pi" : "Original",
					);
					expect(snapshot.project.undo.length).toBe(step === 6 ? 1 : 0);
					if (step === 7) expect(snapshot.project.redo.length).toBe(1);
				}
				const args = [
					{},
					{},
					{},
					{ revision, commands: [command] },
					{ revision, commands: [command] },
					{ proposal_id: proposal },
					{ revision },
				];
				const name = names[step];
				const delta = name
					? {
							tool_calls: [
								{
									index: 0,
									id: `call_${step}`,
									type: "function",
									function: { name, arguments: JSON.stringify(args[step]) },
								},
							],
						}
					: { content: "Renamed and restored." };
				step++;
				const chunk = (delta: object, finish_reason: string | null) =>
					"data: " +
					JSON.stringify({
						id: "local",
						object: "chat.completion.chunk",
						created: 1,
						model: "editor",
						choices: [{ index: 0, delta, finish_reason }],
					}) +
					"\n\n";
				return new Response(
					chunk({ role: "assistant", ...delta }, null) +
						chunk({}, name ? "tool_calls" : "stop") +
						"data: [DONE]\n\n",
					{ headers: { "content-type": "text/event-stream" } },
				);
			} catch (error) {
				issue = error;
				return new Response("fixture rejected request", { status: 400 });
			}
		},
	});
	writeFileSync(
		join(piDir, "models.json"),
		JSON.stringify({
			providers: {
				proof: {
					baseUrl: `http://127.0.0.1:${model.port}/v1`,
					api: "openai-completions",
					apiKey: "synthetic",
					models: [{ id: "editor" }],
				},
			},
		}),
	);
	let child: ReturnType<typeof start> | undefined;
	function start() {
		return Bun.spawn(
			[process.execPath, "apps/server/main.ts", "--socket", socket],
			{ cwd: root, env, stdout: "ignore", stderr: "pipe" },
		);
	}
	async function boot() {
		child = start();
		await until(async () => {
			try {
				const info = JSON.parse(
					readFileSync(join(data, "daemon.json"), "utf8"),
				);
				url = `http://127.0.0.1:${info.port}`;
				token = info.token;
				return (
					await fetch(`${url}/health`, {
						headers: { authorization: `Bearer ${token}` },
					})
				).ok;
			} catch {
				return false;
			}
		}, Boolean);
	}
	async function cli(...args: string[]) {
		const proc = Bun.spawn(
			[process.execPath, "apps/cli/main.ts", ...args, "--json"],
			{ cwd: root, env, stdout: "pipe", stderr: "pipe" },
		);
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (code !== 0) throw Error(stdout + stderr);
		return JSON.parse(stdout);
	}
	try {
		await boot();
		const created = await cli("create", project, "--name", "Original");
		base = `/api/projects/${encodeURIComponent(created.project.id)}`;
		const state = await api(`${base}/agent`);
		expect(state.agent.models.map((m: { id: string }) => m.id)).toContain(
			"proof/editor",
		);
		await cli(
			"agent",
			"prompt",
			"Rename this project and undo the edit.",
			"--model",
			"proof/editor",
			"--project",
			project,
		);
		const done = await until(
			() => api(`${base}/agent`),
			(v) => !v.agent.running,
		);
		if (issue) throw issue;
		expect(done.agent.error).toBeNull();
		expect(step).toBe(8);
		expect(done.agent.messages.at(-1)).toEqual({
			role: "assistant",
			text: "Renamed and restored.",
		});
		expect(
			(await cli("agent", "status", "--project", project)).agent.messages,
		).toEqual(done.agent.messages);
		child?.kill("SIGTERM");
		await child?.exited;
		await boot();
		expect(
			(await cli("agent", "status", "--project", project)).agent.messages,
		).toEqual(done.agent.messages);
	} finally {
		child?.kill("SIGTERM");
		await child?.exited;
		model.stop(true);
	}
}, 75_000);
