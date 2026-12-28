import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type PiAgentAction,
	type PiAgentState,
	piAgentActionLabel,
} from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";

// 언어판 from the AI 작업실 (#2175), the way a person asks for it: one prompt in a video's own conversation, a fake
// model that calls the tools, the real daemon and CLI. Set FISHCUT_TEST_PROGRAM_ROOT to fishcut.app/Contents/Resources/
// fishcut to run the same scenario on the shipped runtime.
const root = join(import.meta.dir, "../../..");
const packaged = process.env.FISHCUT_TEST_PROGRAM_ROOT;
const program = packaged || root;
const bun = packaged ? join(packaged, "bin", "bun") : process.execPath;
const prompt = "이 영상의 영어판 만들어 줘";
type Call = { name: string; args: Record<string, unknown> };
type Result = Record<string, unknown>;
const cli = (...argv: string[]): Call => ({
	name: "fishcut_cli",
	args: { argv },
});

let foreign = "";
const made: { id?: string; name?: string } = {};
async function* storyboard(): AsyncGenerator<Call, void, Result> {
	const help = yield cli();
	expect(String(help.help)).toContain("create --lang");
	// a request that names another project or a path is refused, and nothing is made
	const other = yield cli("create", "--from", foreign, "--lang", "en");
	expect(other).toMatchObject({ ok: false, code: "language_version_source" });
	const two = yield cli("create", "--lang", "en", "--lang", "ko");
	expect(two.ok).toBe(false);
	const version = yield cli("create", "--lang", "en", "--name", "Dev demo EN");
	expect(version.ok).toBe(true);
	made.id = String(version.project_id);
	made.name = String(version.name);
	expect(JSON.stringify(version)).not.toContain(program);
}

function completion(step: number, call?: Call) {
	const delta = call
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${step}`,
						type: "function",
						function: { name: call.name, arguments: JSON.stringify(call.args) },
					},
				],
			}
		: {
				content:
					"영어판 프로젝트를 만들었습니다. 모든 영상에서 열어 번역해 주세요.",
			};
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	return new Response(
		chunk({ role: "assistant", ...delta }, null) +
			chunk({}, call ? "tool_calls" : "stop") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

test("a prompt in a video's conversation makes its language version as one new project and keeps the conversation there", async () => {
	const dir = realpathSync(mkdtempSync("/tmp/fc-pi-lang-e2e-"));
	const socket = join(dir, "daemon.sock"),
		data = join(dir, "data"),
		source = join(data, "projects", "devdemo"),
		sibling = join(data, "projects", "sibling");
	foreign = sibling;
	const pi = join(dir, "pi");
	mkdirSync(pi);
	let failure: unknown;
	const model = storyboard();
	let turn = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			try {
				expect(new URL(req.url).pathname).toBe("/v1/chat/completions");
				const body = await req.json();
				expect(
					body.messages.some(
						(m: { role: string; content: unknown }) =>
							m.role === "user" && JSON.stringify(m.content).includes(prompt),
					),
				).toBe(true);
				const names = body.tools.map(
					(t: { function: { name: string } }) => t.function.name,
				);
				expect(names).toContain("fishcut_cli");
				// the tool for a new project of the AI 작업실 without a project is not this conversation's
				expect(names).not.toContain("project_create");
				const last = body.messages.at(-1);
				const output: Result =
					turn > 0 && last.role === "tool" ? JSON.parse(last.content) : {};
				const next = await model.next(output);
				return completion(turn++, next.done ? undefined : next.value);
			} catch (error) {
				failure = error;
				return new Response("Fixture stopped", { status: 400 });
			}
		},
	});
	writeFileSync(
		join(pi, "models.json"),
		JSON.stringify({
			providers: {
				local: {
					baseUrl: `${server.url.origin}/v1`,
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
		...(packaged ? {} : { FISHCUT_FFMPEG_CACHE: ffmpegCache() }),
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
	};
	const daemon = Bun.spawn([bun, "apps/server/main.ts", "--socket", socket], {
		cwd: program,
		env,
		stdout: "ignore",
		stderr: "inherit",
	});
	async function run(...args: string[]) {
		const proc = Bun.spawn([bun, "apps/cli/main.ts", ...args, "--json"], {
			cwd: program,
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (code) throw Error(stdout + stderr);
		return JSON.parse(stdout);
	}
	try {
		const file = join(data, "daemon.json");
		for (let i = 0; i < 250 && !(await Bun.file(file).exists()); i++)
			await Bun.sleep(40);
		const { url, token } = JSON.parse(readFileSync(file, "utf8")) as {
			url: string;
			token: string;
		};
		const {
			project: { id },
		} = await run("create", source, "--name", "Dev demo");
		await run("create", sibling, "--name", "Sibling");
		await run(
			"--project",
			source,
			"apply",
			JSON.stringify({
				type: "script.set",
				params: { lines: [{ id: "a", text: "안녕하세요. 영상을 만듭니다." }] },
			}),
		);
		const api = async (path: string, body?: object) => {
			const res = await fetch(`${url}${path}`, {
				method: body ? "POST" : "GET",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: body && JSON.stringify(body),
			});
			if (!res.ok) throw Error(await res.text());
			return res.json();
		};
		const listed = async () =>
			(await api("/api/projects")).projects as { id: string; name: string }[];
		const before = (await listed()).map((p) => p.id).sort();
		expect(before).toHaveLength(2);
		await api(`/api/projects/${id}/agent/prompt`, {
			text: prompt,
			model: "local/fixture",
		});
		const deadline = Date.now() + 45_000;
		let state: PiAgentState;
		do {
			state = (await api(`/api/projects/${id}/agent`)).agent;
			if (failure) throw failure;
			if (!state.running) break;
			await Bun.sleep(60);
		} while (Date.now() < deadline);
		expect(state.running).toBe(false);
		expect(state.error).toBeNull();
		expect(state.messages.at(-1)?.text).toContain("영어판");
		// the conversation did not move: no handoff to the new project (that is `project_create`'s, #2161)
		expect(state.created_project_id).toBeUndefined();
		// exactly one new project, in the list the main screen reads
		const after = await listed();
		expect(after).toHaveLength(3);
		const added = after.filter((p) => !before.includes(p.id));
		expect(added.map((p) => p.id)).toEqual([made.id as string]);
		expect(added[0]?.name).toBe(made.name as string);
		const version = await api(`/api/projects/${made.id}`);
		expect(version.doc.language).toBe("en");
		expect(version.doc.derived_from.path).toBe(source);
		expect(
			version.doc.script.lines.map((l: { text: string }) => l.text),
		).toEqual(["안녕하세요. 영상을 만듭니다."]);
		// its own conversation is empty: the translation is asked for there
		const fresh: PiAgentState = (await api(`/api/projects/${made.id}/agent`))
			.agent;
		expect(fresh.messages).toEqual([]);
		// the sibling named in the refused call has no version, and the source kept its language
		const sibling_ = await api(`/api/projects/${before.find((b) => b !== id)}`);
		expect(sibling_.doc.derived_from).toBeUndefined();
		// the activity list names it, one row for each of the three `create` calls (the two refused ones too)
		const named = (state.actions ?? []).filter(
			(a) => a.operation === "language_version",
		);
		expect(named).toHaveLength(3);
		expect(piAgentActionLabel(named[0] as PiAgentAction)).toBe("언어판 만들기");
		for (const action of state.actions ?? [])
			expect(JSON.stringify(action)).not.toContain(dir);
	} finally {
		daemon.kill("SIGTERM");
		await daemon.exited;
		server.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}, 60_000);
