// This computer's Claude Code in the AI 작업실 (#2826), as a person has it: connected with the real CLI as a process, and
// asked from the window's port and from a terminal, against a daemon in this one. The program is a stand-in
// (fake-claude.ts); its hook, the macOS sandbox and the `fishcut` command inside it are the real ones.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	PI_CLAUDE_NOT_USED,
	type PiAgentState,
	type PiProjectActivity,
} from "@fishcut/core/agent";
import { cleanup, cli, REPO, tempDir } from "../../cli/test/helpers.ts";
import { Daemon } from "../src/daemon.ts";
import { type FakeWords, installFakeClaude } from "./fake-claude.ts";

const mac = process.platform === "darwin" && process.arch === "arm64";
const root = realpathSync(tempDir());
const dataDir = join(root, "data");
const claude = installFakeClaude(root);
const SET: Record<string, string | undefined> = {
	PI_CODING_AGENT_DIR: join(root, "pi"),
	PI_OFFLINE: "1",
	FISHCUT_PROJECTS_DIR: join(root, "projects"),
	ANTHROPIC_API_KEY: undefined,
	ANTHROPIC_OAUTH_TOKEN: undefined,
};
const before = Object.keys(SET).map((name) => [name, process.env[name]]);
const setEnv = (values: Iterable<(string | undefined)[]>) => {
	for (const [name = "", value] of values)
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
};

let daemon: Daemon;
beforeAll(() => {
	setEnv(Object.entries(SET));
	for (const folder of ["web", "pi", "projects"]) mkdirSync(join(root, folder));
	daemon = new Daemon({
		dataDir,
		webDir: join(root, "web"),
		channelSync: { auto: false },
		piConnections: { claudeCode: { offered: true, env: claude.env } },
	});
	daemon.start();
});
afterAll(async () => {
	await daemon.stop();
	setEnv(before);
	cleanup(root);
});

const providers = (...args: string[]) =>
	cli(dataDir, ["agent", "providers", ...args]);
const http = async (path: string, body?: object, from?: string) => {
	const token = await Bun.file(join(dataDir, "daemon.json")).json();
	const res = await fetch(daemon.url + path, {
		method: body ? "POST" : "GET",
		headers: {
			authorization: `Bearer ${token.token}`,
			"content-type": "application/json",
			...(from ? { "x-forwarded-for": from } : {}),
		},
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	// biome-ignore lint/suspicious/noExplicitAny: test reads the daemon's JSON
	return { status: res.status, json: (await res.json()) as any };
};
/** The conversation at `base`, once nothing runs in it. */
async function settled(base: string): Promise<PiAgentState> {
	const until = Date.now() + 20_000;
	for (;;) {
		const { agent } = (await http(base)).json as { agent: PiAgentState };
		if (!agent.running) return agent;
		if (Date.now() > until) throw new Error("the turn did not end");
		await Bun.sleep(20);
	}
}
async function say(base: string, text: string): Promise<PiAgentState> {
	const [at, conversation] = base.split("?");
	const sent = await http(
		`${at}/prompt${conversation ? `?${conversation}` : ""}`,
		{ text },
	);
	if (sent.status !== 200) throw new Error(JSON.stringify(sent.json));
	return settled(base);
}
const openVideo = (name: string) =>
	daemon.projects.list().find((video) => basename(video.dir) === name) ??
	daemon.projects.open(join(root, "projects", name), { create: true, name })
		.project;
const typed = (words: readonly FakeWords[]) =>
	words.filter(({ isSynthetic }) => !isSynthetic).map(({ text }) => text);
/** `fishcut` in a terminal until it ends. `keys` gets what came since the last ones, and says what to type next. */
async function terminalChat(keys: (fresh: string) => string | undefined) {
	let screen = "";
	let from = 0;
	const terminal = Bun.spawn([join(REPO, "fishcut")], {
		cwd: REPO,
		env: {
			...process.env,
			FISHCUT_DATA_DIR: dataDir,
			FISHCUT_SOCKET: daemon.socketPath,
		},
		terminal: {
			data(tty, chunk) {
				screen += Buffer.from(chunk).toString("utf8");
				const next = keys(screen.slice(from));
				if (next === undefined) return;
				from = screen.length;
				tty.write(`${next}\r`);
			},
		},
	});
	const timer = setTimeout(() => terminal.kill("SIGKILL"), 20_000);
	try {
		return { code: await terminal.exited, screen };
	} finally {
		clearTimeout(timer);
	}
}

describe.skipIf(!mac)("this computer's Claude Code", () => {
	test("is connected from a terminal, which says first what it needs", async () => {
		const offer = (await providers("list")).stdout;
		expect(offer).toStartWith("no model service is connected\n");
		expect(offer).toMatch(
			/login claude-code {2}\(Claude, answered by the Claude Code of this computer\)/,
		);

		claude.set({ version: "2.1.210" });
		const old = await providers("login", "claude-code", "--json");
		expect(old.code).not.toBe(0);
		expect(old.stdout + old.stderr).toMatch(/claude_code_old/);
		expect(old.stdout + old.stderr).toMatch(/2\.1\.210.*claude update/);

		claude.set({ auth: { loggedIn: false } });
		const waiting = providers("login", "claude-code", "--wait");
		await Bun.sleep(1500);
		claude.set({});
		const connected = await waiting;
		expect(connected.code, connected.stderr).toBe(0);
		expect(connected.stderr).toContain("claude auth login");
		expect(connected.stdout).toStartWith("connected claude-code: ");
		expect(connected.stdout).toContain("(Claude Max)");
		expect(connected.stdout).toContain("it sends Anthropic what");
		expect(connected.stdout).toContain("the default model is Claude Fable now");
		// who the account belongs to is nobody's business here
		expect(connected.stdout).not.toMatch(/example/i);

		const listed = (await providers("list")).stdout;
		expect(listed).toContain(
			"  claude-code: Claude Code, answered on this computer, Claude Max, 4 models\n",
		);
		expect(listed).not.toContain("login claude-code");
	}, 30_000);

	test("answers a window's conversation, with the project's own tools", async () => {
		const video = openVideo("window");
		const base = `/api/projects/${video.id}/agent`;
		const sent = await http(`${base}/prompt`, {
			text: "bash fishcut show && cat document.json | head -c 20\nwait 300\nsay 다 읽었습니다",
		});
		expect(sent.status, JSON.stringify(sent.json)).toBe(200);
		// another screen's list says who works there
		let working: PiProjectActivity | undefined;
		for (const until = Date.now() + 10_000; !working; await Bun.sleep(20)) {
			if (Date.now() > until) throw new Error("it is not in the list");
			working = (await http("/api/agent/activity")).json.activity.find(
				(row: PiProjectActivity) => row.project_id === video.id,
			);
		}
		expect(working.by).toBe("claude-code");
		const state = await settled(base);
		expect(state).toMatchObject({
			error: null,
			model: "claude-code/fable",
			permission_mode: "default",
		});
		expect(state.messages.at(-1)).toEqual({
			role: "assistant",
			text: "다 읽었습니다",
			by: "claude-code",
		});
		expect(state.actions).toEqual([
			expect.objectContaining({ tool: "fishcut_cli", status: "done" }),
		]);
		expect(claude.runs().at(-1)?.cwd).toBe(video.dir);

		// a phone reads the same conversation, and is told what it cannot use there
		const elsewhere = "100.64.0.11";
		const phone = (await http(base, undefined, elsewhere)).json.agent;
		expect(phone.messages.at(-1)).toMatchObject({ by: "claude-code" });
		expect(phone.models).toEqual([]);
		const refused = await http(`${base}/prompt`, { text: "계속" }, elsewhere);
		expect(refused.status).toBe(409);
		expect(refused.json.error.code).toBe("claude_code_this_computer");
	}, 40_000);

	test("starts a video from the start window and goes on in it", async () => {
		const { conversation_id: id } = (
			await http("/api/agent/workspace/conversations", {})
		).json.agent as PiAgentState;
		const base = `/api/agent/workspace?conversation=${id}`;
		const runs = claude.runs().length;
		const planned = await say(
			base,
			`bash fishcut tool project_create '{"name":"가을 쇼츠"}'\nsay 만들었습니다`,
		);
		const made = planned.created_project_id;
		if (!made) throw new Error(JSON.stringify(planned));
		const video = daemon.projects.get(made);
		const there = await settled(`/api/projects/${made}/agent`);
		// the request went on there by itself, in the new video's folder, and stands in its conversation once
		const [first, second] = claude.runs().slice(runs);
		expect(first?.cwd).toBe(dataDir);
		expect(second?.cwd).toBe(video.dir);
		expect(there.messages.filter(({ role }) => role === "user")).toHaveLength(
			1,
		);
		expect(there.model).toBe("claude-code/fable");
	}, 40_000);

	test("answers an analysis too, without the files of this computer", async () => {
		const { json } = await http("/api/projects", {
			analysis: { url: "https://www.youtube.com/shorts/AAAAAAAAAAA" },
		});
		const { id } = json.project;
		const { dir } = daemon.projects.get(id);
		const state = await say(
			`/api/projects/${id}/agent`,
			`bash fishcut show && echo SHOWN\nbash cat ${dir}/document.json\nbash fishcut stage approve draft_approval\nrecall`,
		);
		const known = state.messages.at(-1)?.text ?? "";
		expect(known).toContain("SHOWN");
		expect(known).toContain("Operation not permitted");
		expect(known).toContain("approval_not_here");
		expect(state).not.toHaveProperty("permission_mode");
	}, 40_000);

	test("asks for the script on a card, and records what the person answers there", async () => {
		const video = openVideo("card");
		const base = `/api/projects/${video.id}/agent`;
		const before = {
			facts: "facts.md",
			plan_research: "plan.md",
			hook_cta_research: "hook-cta.md",
			script_listener_check: "review_1.md",
		};
		const sent = await http(`${base}/prompt`, {
			text: [
				...Object.entries(before).map(
					([stage, note]) =>
						`bash echo ${stage} | fishcut production-file write ${note} && fishcut stage done ${stage} --evidence ${note}`,
				),
				"bash printf '첫 줄\\n둘째 줄\\n' | fishcut production-file write script.txt",
				"bash fishcut stage approve script_approval --script script.txt",
				"recall",
			].join("\n"),
		});
		expect(sent.status, JSON.stringify(sent.json)).toBe(200);
		let card: PiAgentState["pending_approval"];
		for (const until = Date.now() + 20_000; !card; await Bun.sleep(30)) {
			const { agent } = (await http(base)).json as { agent: PiAgentState };
			card = agent.pending_approval;
			if (!card && !agent.running)
				throw new Error(`no card: ${agent.messages.at(-1)?.text}`);
			if (Date.now() > until) throw new Error("no card came");
		}
		expect(card).toMatchObject({
			kind: "script",
			lines: [{ text: "첫 줄" }, { text: "둘째 줄" }],
		});
		const answer = { id: card.id, stage_approved: true };
		expect((await http(`${base}/approval`, answer)).status).toBe(200);
		const known = (await settled(base)).messages.at(-1)?.text ?? "";
		expect(known).toContain("approved");
		expect(known).not.toContain("approval_");
		const { stages } = await Bun.file(join(video.dir, "stages.json")).json();
		expect(stages.script_approval).toMatchObject({ via: "card" });
	}, 60_000);

	test("is a person's: a terminal chat gets an answer, and a command without a terminal does not", async () => {
		const video = openVideo("alone");
		const alone = await cli(
			dataDir,
			["agent", "prompt", "say no", "--project", video.dir, "--json"],
			{},
		);
		expect(alone.code).not.toBe(0);
		expect(alone.stdout + alone.stderr).toContain("claude_code_needs_person");

		const question = "say 안녕하세요, 무엇을 만들까요?";
		const words = claude.words().length;
		let asked = false;
		const { code, screen } = await terminalChat((fresh) => {
			const answered = asked ? fresh.lastIndexOf("무엇을 만들까요?\r\n") : 0;
			if (answered < 0 || fresh.lastIndexOf("fishcut> ") < answered) return;
			if (asked) return "/exit";
			asked = true;
			return question;
		});
		expect(code, screen).toBe(0);
		expect(typed(claude.words().slice(words))).toEqual([question]);
	}, 40_000);

	test("leaves with its models named, and its own sign-in as it was", async () => {
		const removed = await providers("remove", "claude-code");
		expect(removed.code, removed.stderr).toBe(0);
		expect(removed.stdout).toStartWith("no model service is connected\n");
		const video = openVideo("window");
		const base = `/api/projects/${video.id}/agent`;
		const refused = await http(`${base}/prompt`, { text: "계속" });
		expect(refused.json.agent?.error ?? refused.json.error?.message).toContain(
			"모델",
		);
		expect((await http(base)).json.agent.messages.at(-1).text).toBe(
			"다 읽었습니다",
		);
	}, 30_000);

	test("says in a terminal why Pi's own Claude is not there, and how it can be", async () => {
		const piHas = (others: object) =>
			writeFileSync(
				join(root, "pi", "auth.json"),
				JSON.stringify({
					anthropic: {
						type: "oauth",
						access: "fixture",
						refresh: "fixture",
						expires: Date.now() + 3_600_000,
					},
					...others,
				}),
			);
		// with another service a model is chosen for this terminal; without one there is nothing to talk to
		piHas({ openai: { type: "api_key", key: "fixture" } });
		let left = false;
		const choice = await terminalChat((fresh) => {
			if (left || !fresh.includes("model> ")) return;
			left = true;
			return "/exit";
		});
		expect(choice.code, choice.screen).toBe(0);
		piHas({});
		const none = await terminalChat(() => undefined);
		expect(none.code, none.screen).toBe(1);
		for (const { screen } of [choice, none]) {
			expect(screen).toContain(PI_CLAUDE_NOT_USED);
			expect(screen).toContain("agent providers login claude-code --wait");
		}
	}, 40_000);
});
