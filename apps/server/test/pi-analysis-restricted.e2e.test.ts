// The chat of an 분석 프로젝트 (#2541) through a real daemon, the CLI over the socket and the window's loopback port,
// against a fake model. The project holds a stranger's video, so its conversation gets none of Pi's own tools, no
// skill files to run and no context files, while an ordinary project keeps what #2565 and #2585 gave it. No network.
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
import type { PiAgentState } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { LOCAL_BUILTIN_TOOLS } from "../src/pi-agent.ts";

const root = join(import.meta.dir, "../../..");
const LINK = "https://www.youtube.com/shorts/AAAAAAAAAAA";
const HOME_SKILL = "HOME_SKILL_MARKER_2541";
const FOLDER_FILE = "FOLDER_AGENTS_MARKER_2541";
/** A skill installed in the data folder: listed by Fishcut's own `fishcut_guide`, whatever Pi loads. */
const DATA_SKILL = "DATA_SKILL_MARKER_2541";
/** Pi's own list, which gives the path of each skill file for `read` and `bash` (#2585). */
const PI_SKILL_LIST = "/data-skill/SKILL.md</location>";

/** One turn as the model saw it: the tools offered, the whole context, and what its `bash` call got back. */
interface Turn {
	tools: string[];
	context: string;
	result?: string;
}

function reply(call?: { name: string; args: object }) {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const output = call
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${crypto.randomUUID()}`,
						type: "function",
						function: {
							name: call.name,
							arguments: JSON.stringify(call.args),
						},
					},
				],
			}
		: { content: "Done." };
	return new Response(
		chunk({ role: "assistant", ...output }, null) +
			chunk({}, call ? "tool_calls" : "stop") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

test("an analysis project's chat has no built-in tools, skill files or context files; an ordinary one keeps them", async () => {
	const dir = realpathSync(mkdtempSync("/tmp/fc-analysis-chat-"));
	const data = join(dir, "data");
	const pi = join(dir, "pi");
	const socket = join(dir, "daemon.sock");
	const touched = join(dir, "ran-by-chat");
	mkdirSync(pi);
	mkdirSync(data);
	const homeSkill = join(dir, ".agents", "skills", "home-skill");
	mkdirSync(homeSkill, { recursive: true });
	writeFileSync(
		join(homeSkill, "SKILL.md"),
		`---\nname: home-skill\ndescription: ${HOME_SKILL}\n---\nBody.\n`,
	);

	const dataSkill = join(data, "skills", "data-skill");
	mkdirSync(dataSkill, { recursive: true });
	writeFileSync(
		join(dataSkill, "SKILL.md"),
		`---\nname: data-skill\ndescription: ${DATA_SKILL}\n---\nBody.\n`,
	);

	const turns: Turn[] = [];
	const model = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const { tools, messages } = await req.json();
			const last = messages.at(-1);
			const turn = turns.at(-1);
			if (last.role === "tool") {
				if (turn) turn.result = JSON.stringify(last.content);
				return reply();
			}
			turns.push({
				tools: tools.map(
					(t: { function: { name: string } }) => t.function.name,
				),
				context: JSON.stringify(messages),
			});
			if (JSON.stringify(last.content).includes("another language"))
				return reply({
					name: "fishcut_cli",
					args: { argv: ["create", "--lang", "en"] },
				});
			if (JSON.stringify(last.content).includes("my numbers"))
				return reply({
					name: "fishcut_cli",
					args: { argv: ["publish", "report"] },
				});
			if (JSON.stringify(last.content).includes("my two uploads"))
				return reply({
					name: "fishcut_cli",
					args: {
						argv: [
							"publish",
							"join",
							"youtube:AAAAAAAAAAA",
							"youtube:BBBBBBBBBBB",
						],
					},
				});
			// what a line in a video could ask for: a shell command
			return reply({ name: "bash", args: { command: `touch '${touched}'` } });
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
		{ cwd: root, env, stdout: "ignore", stderr: "ignore" },
	);
	async function cli(...args: string[]) {
		const p = Bun.spawn(
			[process.execPath, "apps/cli/main.ts", "--no-start", ...args, "--json"],
			{ cwd: root, env, stdout: "pipe", stderr: "pipe" },
		);
		const [out, err, code] = await Promise.all([
			new Response(p.stdout).text(),
			new Response(p.stderr).text(),
			p.exited,
		]);
		return { code, json: out ? JSON.parse(out) : undefined, err: out + err };
	}
	const ok = async (...args: string[]) => {
		const got = await cli(...args);
		expect(got.code, `${args.join(" ")}: ${got.err}`).toBe(0);
		return got.json;
	};
	try {
		const file = join(data, "daemon.json");
		for (
			let i = 0;
			i < 250 && !(await Bun.file(file).exists()) && daemon.exitCode === null;
			i++
		)
			await Bun.sleep(40);
		const { url, token } = await Bun.file(file).json();
		const window = (path: string, body?: object) =>
			fetch(url + path, {
				method: body ? "POST" : "GET",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: body && JSON.stringify(body),
			});
		const idle = async (id: string) => {
			const until = Date.now() + 15_000;
			for (;;) {
				const res = await window(`/api/projects/${id}/agent`);
				const { agent } = (await res.json()) as { agent: PiAgentState };
				if (!agent.running) return expect(agent.error).toBeNull();
				if (Date.now() > until) throw new Error("the turn did not finish");
				await Bun.sleep(30);
			}
		};
		/** One prompt over the socket and one from the window, each as the model saw it. */
		const ask = async (project: { id: string; path: string }) => {
			const seen: Turn[] = [];
			const before = turns.length;
			await ok(
				"--project",
				project.path,
				"agent",
				"prompt",
				"over the socket",
				"--model",
				"local/fixture",
			);
			await idle(project.id);
			seen.push(turns.at(-1) as Turn);
			const res = await window(`/api/projects/${project.id}/agent/prompt`, {
				text: "from the window",
				model: "local/fixture",
			});
			expect(res.status).toBe(200);
			await idle(project.id);
			seen.push(turns.at(-1) as Turn);
			expect(turns.length - before).toBe(2);
			return seen;
		};

		// the most a person can choose (#2572): an analysis project's chat gets nothing from it
		await ok("agent", "default-permission", "yolo");
		const analysis = (await ok("create", "--analysis", LINK)).project;
		const ordinary = (await ok("create", join(dir, "ordinary"))).project;
		for (const project of [analysis, ordinary])
			writeFileSync(join(project.path, "AGENTS.md"), FOLDER_FILE);

		const mode = async (project: { id: string }) =>
			(
				(await (await window(`/api/projects/${project.id}/agent`)).json()) as {
					agent: PiAgentState;
				}
			).agent.permission_mode;
		expect([await mode(analysis), await mode(ordinary)]).toEqual([
			undefined,
			"yolo",
		]);
		const LOCAL_EXTRA_TOOLS = [
			"bash_background",
			"bash_status",
			"bash_stop",
			"subagent_run",
		];
		const restricted = await ask(analysis);
		for (const turn of restricted) {
			for (const builtin of [...LOCAL_BUILTIN_TOOLS, ...LOCAL_EXTRA_TOOLS])
				expect(turn.tools).not.toContain(builtin);
			// the Fishcut tools of a local window stay
			expect(turn.tools).toContain("fishcut_cli");
			expect(turn.tools).toContain("project_inspect");
			// a full analysis is done with these and fishcut_cli alone (#2539)
			expect(turn.tools).toContain("reference_questions");
			expect(turn.tools).toContain("reference_answer");
			expect(turn.tools).toContain("reference_look");
			expect(turn.context).not.toContain(FOLDER_FILE);
			expect(turn.context).not.toContain(HOME_SKILL);
			expect(turn.context).not.toContain(PI_SKILL_LIST);
			expect(turn.context).not.toContain("with file and shell tools");
			// the skills installed in Fishcut are still listed, as for any chat in a local window
			expect(turn.context).toContain(DATA_SKILL);
			expect(turn.result).toContain("bash not found");
		}
		expect(existsSync(touched)).toBe(false);
		expect(restricted[0]?.tools.sort()).toEqual(restricted[1]?.tools.sort());

		const full = async (project: { id: string; path: string }) => {
			for (const turn of await ask(project)) {
				for (const builtin of [...LOCAL_BUILTIN_TOOLS, ...LOCAL_EXTRA_TOOLS])
					expect(turn.tools).toContain(builtin);
				expect(turn.tools).toContain("fishcut_cli");
				expect(turn.context).toContain(FOLDER_FILE);
				expect(turn.context).toContain(PI_SKILL_LIST);
				// no chat reads the skills of the home folder since #2585
				expect(turn.context).not.toContain(HOME_SKILL);
			}
		};
		// a language version would copy the video into an ordinary project
		const projects = async () =>
			((await (await window("/api/projects")).json()) as { projects: object[] })
				.projects.length;
		const before = await projects();
		await ok(
			"--project",
			analysis.path,
			"agent",
			"prompt",
			"make it in another language",
			"--model",
			"local/fixture",
		);
		await idle(analysis.id);
		expect(turns.at(-1)?.result).toContain("language_version_of_analysis");
		expect(await projects()).toBe(before);

		// nor does a stranger's video get this person's channel numbers (#2685); a video's own conversation does
		const numbers = async (
			project: { id: string; path: string },
			asked = "my numbers",
		) => {
			await ok(
				"--project",
				project.path,
				"agent",
				"prompt",
				asked,
				"--model",
				"local/fixture",
			);
			await idle(project.id);
			return turns.at(-1)?.result ?? "";
		};
		expect(await numbers(analysis)).toContain(
			"channel_numbers_not_available_here",
		);
		expect(await numbers(ordinary)).toContain("period_days");
		// nor may a line in that video put posts together or apart (#2686)
		expect(await numbers(analysis, "count my two uploads as one")).toContain(
			"channel_numbers_not_available_here",
		);
		// a video's own conversation runs it, and the daemon answers: there are no such posts here
		expect(await numbers(ordinary, "count my two uploads as one")).toContain(
			"no_post",
		);

		await full(ordinary);
		expect(existsSync(touched)).toBe(true);

		// a marker file that cannot be read says nothing about any project: every chat is held back, and the file is
		// not written over
		const markers = join(data, "project-analysis.json");
		writeFileSync(markers, "{ broken");
		for (const turn of await ask(ordinary))
			for (const builtin of [...LOCAL_BUILTIN_TOOLS, ...LOCAL_EXTRA_TOOLS])
				expect(turn.tools).not.toContain(builtin);
		const refused = await cli("create", "--analysis", LINK);
		expect(refused.code).not.toBe(0);
		expect(refused.err).toContain("analysis_not_saved");
		expect(refused.err).toContain("project-analysis.json");
		expect(readFileSync(markers, "utf8")).toBe("{ broken");
	} finally {
		daemon.kill();
		await daemon.exited;
		model.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}, 60_000);
