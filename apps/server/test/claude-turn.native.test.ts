// Turns that this computer's Claude Code answers (#2826): a stand-in program (fake-claude.ts) under the real host, gate
// and macOS sandbox. No network and no account.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	InMemoryCredentialStore,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { PiAgentState, PiPermissionRequest } from "@fishcut/core/agent";
import { Type } from "typebox";
import { PiAgentHost, type PiSessionOptions } from "../src/pi-agent.ts";
import { DEFAULT_CONVERSATION } from "../src/pi-conversations.ts";
import { makeProjectCreateTool, workspacePiTools } from "../src/pi-tools.ts";
import type { PickedPost } from "../src/publishing/publishing.ts";
import { type FakeWords, installFakeClaude } from "./fake-claude.ts";

// Every turn starts real processes, and a busy Mac starts them slowly.
setDefaultTimeout(60_000);

const mac = process.platform === "darwin" && process.arch === "arm64";
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const clean of cleanups.splice(0).reverse()) await clean();
});

const tool = (
	name: string,
	execute: ToolDefinition["execute"],
	parameters = Type.Object({}),
): ToolDefinition => ({
	name,
	label: name,
	description: `The ${name} tool`,
	parameters,
	execute,
});
const saying = (text: string, details: object = {}) => ({
	content: [{ type: "text" as const, text }],
	details,
});
const inspect = tool("project_inspect", async () => saying("a video of 12 s"));

async function setup({ connected = true } = {}) {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "fc-claude-")));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const at = {
		root,
		data: join(root, "data"),
		project: join(root, "project"),
		outside: join(root, "outside"),
	};
	for (const folder of [at.data, at.project, at.outside]) mkdirSync(folder);
	writeFileSync(join(at.project, "document.json"), "DOCUMENT");
	writeFileSync(join(at.project, "script.txt"), "PROJECT TEXT");
	writeFileSync(join(at.outside, "secret.txt"), "OUTSIDE TEXT");
	const claude = installFakeClaude(root);
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const other = fauxProvider({ provider: "other", models: [{ id: "chat" }] });
	runtime.registerNativeProvider(other.provider);
	await runtime.setRuntimeApiKey(other.provider.id, "fixture-only");
	await runtime.refresh({
		allowNetwork: false,
		providers: [other.provider.id],
	});
	const open = () => {
		const host = new PiAgentHost(
			at.data,
			async () => runtime,
			undefined,
			undefined,
			{ claudeCode: { offered: true, env: claude.env } },
		);
		cleanups.push(() => host.dispose());
		return host;
	};
	const host = open();
	if (connected) await host.registerProvider({ id: "claude-code" });

	const here: PiSessionOptions = {
		onThisComputer: true,
		claudeCode: true,
		cwd: at.project,
	};
	const idle = async (id = "video", of = host): Promise<PiAgentState> => {
		const end = Date.now() + 20_000;
		while (of.isRunning(id)) {
			if (Date.now() > end) throw new Error("the turn did not end");
			await Bun.sleep(5);
		}
		return of.state(id);
	};
	const start = (
		text: string,
		options: PiSessionOptions = here,
		tools: readonly ToolDefinition[] = [inspect],
		model = "claude-code/opus",
		attached: { picked?: PickedPost; reference?: string } = {},
	) =>
		host.prompt(
			"video",
			{ text, model, ...attached },
			tools,
			DEFAULT_CONVERSATION,
			undefined,
			undefined,
			options,
		);
	const turn = async (...given: Parameters<typeof start>) => {
		await start(...given);
		return idle();
	};
	const until = async <T>(look: () => T | undefined | false | Promise<T>) => {
		const end = Date.now() + 15_000;
		for (;;) {
			const found = await look();
			if (found) return found;
			if (Date.now() > end) throw new Error("it did not come");
			await Bun.sleep(5);
		}
	};
	const pending = (): Promise<PiPermissionRequest> =>
		until(() => host.permissions.requests.pending("video")) as never;
	return {
		at,
		claude,
		host,
		open,
		other,
		here,
		start,
		turn,
		idle,
		until,
		pending,
		answer: (request: PiPermissionRequest, answer: "once" | "decline") =>
			host.permissions.requests.answer("video", request.id, answer),
	};
}

const typed = (words: readonly FakeWords[]) =>
	words.filter(({ isSynthetic }) => !isSynthetic).map(({ text }) => text);
const told = (words: readonly FakeWords[]) =>
	words.filter(({ isSynthetic }) => isSynthetic).map(({ text }) => text);

describe.skipIf(!mac)("a conversation", () => {
	test("is answered by Claude Code, and its next turn goes on with Claude Code's own record", async () => {
		const { claude, start, idle, turn, until, host, at } = await setup();
		await start("say One two three four five six seven eight nine ten");
		const partial = await until(async () => {
			const said = (await host.state("video")).messages[1];
			return said?.text.startsWith("One") ? said : undefined;
		});
		expect(partial).toMatchObject({ role: "assistant", by: "claude-code" });
		expect((await idle()).messages).toEqual([
			{
				role: "user",
				text: "say One two three four five six seven eight nine ten",
			},
			{
				role: "assistant",
				text: "One two three four five six seven eight nine ten",
				by: "claude-code",
			},
		]);
		const second = await turn(
			"recall",
			undefined,
			undefined,
			"claude-code/haiku",
		);
		expect(second.messages.at(-1)?.text).toContain("Claude: One two three");
		expect(second).toMatchObject({
			error: null,
			model: "claude-code/haiku",
			project_model: "claude-code/haiku",
			usage: {
				totals: { input_tokens: 20, output_tokens: 10, cache_read_tokens: 200 },
			},
		});
		// the words went as they were typed, and nothing was put before them
		expect(claude.words()).toEqual([
			expect.objectContaining({
				client_composed: true,
				origin: { kind: "human" },
				text: "say One two three four five six seven eight nine ten",
			}),
			expect.objectContaining({ run: 2, text: "recall" }),
		]);
		const [first, resumed] = claude.runs();
		const flagOf = (args: string[] | undefined, flag: string) =>
			args?.[args.indexOf(flag) + 1];
		expect(flagOf(first?.args, "--model")).toBe("opus");
		expect(flagOf(resumed?.args, "--model")).toBe("haiku");
		expect(flagOf(resumed?.args, "--resume")).toBe(
			flagOf(first?.args, "--session-id") as string,
		);
		expect(first?.cwd).toBe(at.project);
		// nothing is left of a turn's own folder
		const { hooks } = JSON.parse(flagOf(first?.args, "--settings") as string);
		const { args } = hooks.PreToolUse[0].hooks[0];
		const socket = flagOf(args, "--unix-socket") as string;
		expect(socket).toContain("/fishcut-claude-");
		expect(existsSync(dirname(socket))).toBe(false);
	});

	test("goes from one model to another with the words that were said meanwhile", async () => {
		const { claude, turn, other } = await setup();
		let seen = "";
		const answer = (context: TranscriptContext) => {
			seen = JSON.stringify(context.messages);
			return fauxAssistantMessage("Blue it is.");
		};
		await turn("say Red or blue?");
		other.setResponses([answer]);
		await turn("The second one", undefined, undefined, "other/chat");
		expect(seen).toContain("Red or blue?");
		const last = await turn("recall");
		expect(told(claude.words())).toEqual([
			expect.stringMatching(
				/User:\nThe second one\n\nAssistant:\nBlue it is\.$/,
			),
		]);
		expect(told(claude.words())[0]).not.toContain("Red or blue?");
		expect(last.messages.at(-1)?.text).toContain("Blue it is.");
		expect(last.messages.map(({ by }) => by)).toEqual([
			undefined,
			"claude-code",
			undefined,
			undefined,
			undefined,
			"claude-code",
		]);
	});

	test("is told what the person picked on a screen, as Pi is: once, and before the words it goes with", async () => {
		const { claude, turn, other } = await setup();
		const with_ = (
			text: string,
			attached: { picked?: PickedPost; reference?: string },
			model?: string,
		) => turn(text, undefined, undefined, model, attached);
		const one = { picked: { post: "instagram:one", days: 28 } };
		await with_("say How did this do?", one);
		const [note, words] = claude.words();
		expect(note).toMatchObject({ isSynthetic: true, shouldQuery: false });
		// the note is all there is to tell: nothing was said before
		expect(note?.text).toStartWith("Fishcut notice, automatic");
		expect(note?.text).toContain("picked the video of the post instagram:one.");
		expect(note?.text).toContain('"--days","28"');
		expect(words?.text).toBe("say How did this do?");

		// it is in Claude Code's record from then on, so the same pick is not told again, and another one alone
		await with_("say And now?", one);
		expect(told(claude.words())).toHaveLength(1);
		await with_("say And this text?", { reference: "youtube:two" });
		const [, second, ...more] = told(claude.words());
		expect(more).toEqual([]);
		expect(second).toContain("the user attached the post youtube:two.");
		expect(second).not.toContain("instagram:one");

		// Pi reads the notes Claude got, and Claude the one Pi got, in its place among the words
		let seen = "";
		other.setResponses([
			(context: TranscriptContext) => {
				seen = JSON.stringify(context.messages);
				return fauxAssistantMessage("Better.");
			},
		]);
		await with_(
			"This one?",
			{ picked: { post: "instagram:three" } },
			"other/chat",
		);
		for (const post of ["instagram:one", "youtube:two", "instagram:three"])
			expect(seen).toContain(`the post ${post}.`);
		const last = await with_("recall", {
			picked: { post: "instagram:three" },
		});
		expect(told(claude.words()).slice(2)).toEqual([
			expect.stringMatching(
				/^What was said [^\n]+\n\nFishcut notice, .*the post instagram:three\..*\n\nUser:\nThis one\?\n\nAssistant:\nBetter\.$/s,
			),
		]);
		// a person reads none of it
		const own = last.messages.slice(0, -1).map(({ text }) => text);
		expect(own).toHaveLength(9);
		expect(own.join()).not.toContain("Fishcut notice");
	});

	test("starts Claude Code's record anew with the words when that one is gone", async () => {
		const { claude, turn, at } = await setup();
		await turn("say The hook is a question");
		for (const name of readdirSync(join(claude.folder, "sessions")))
			rmSync(join(claude.folder, "sessions", name));
		const { messages, error } = await turn("recall");
		expect(error).toBeNull();
		expect(messages.at(-1)?.text).toContain("The hook is a question");
		expect(messages.map(({ role }) => role)).toEqual([
			"user",
			"assistant",
			"user",
			"assistant",
		]);
		expect(claude.runs()).toHaveLength(3);
		// and the turn after that goes on with the new one
		await turn("recall");
		expect(claude.runs()).toHaveLength(4);
		// a project folder that moved has none either: Claude Code files its records by folder
		const moved = join(at.root, "moved");
		mkdirSync(moved);
		await turn("recall", {
			onThisComputer: true,
			claudeCode: true,
			cwd: moved,
		});
		expect(claude.runs().at(-1)?.args).toContain("--session-id");
		expect(told(claude.words()).at(-1)).toContain("The hook is a question");
	});

	test("says what Claude Code said when it is refused, and asks nobody else", async () => {
		const { claude, turn } = await setup();
		const refusal =
			"API Error: 400 Third-party apps now draw from your extra usage";
		const state = await turn(`refuse ${refusal}`);
		expect(state.error).toBe(
			`Claude Code가 답하지 못했습니다. (${refusal}) 다른 모델이나 계정으로 다시 보내지 않았습니다.`,
		);
		expect(state.messages).toEqual([
			{ role: "user", text: `refuse ${refusal}` },
		]);
		expect(claude.runs()).toHaveLength(1);
		// a program that dies says why beside its lines
		expect((await turn("die Segmentation fault")).error).toContain(
			"(Segmentation fault)",
		);
		// and the next answer takes the error away
		expect((await turn("say Fine again")).error).toBeNull();
	});

	test("takes words sent into it, and keeps the ones Claude never read", async () => {
		const { host, start, idle, until, claude } = await setup();
		await start("say First\nwait 400\nsay Second");
		await until(async () =>
			(await host.state("video")).messages.some(({ text }) => text === "First"),
		);
		await host.steer("video", { text: "say Make it blue" });
		await host.steer("video", { text: "say Thanks", mode: "follow_up" });
		expect((await idle()).messages.map(({ text }) => text)).toEqual([
			"say First\nwait 400\nsay Second",
			"First",
			"say Make it blue",
			"Make it blue",
			"Second",
			"say Thanks",
			"Thanks",
		]);
		expect(claude.words().map(({ priority }) => priority)).toEqual([
			undefined,
			"next",
			"later",
		]);

		await start("say Long\nwait 5000");
		await until(async () =>
			(await host.state("video")).messages.some(({ text }) => text === "Long"),
		);
		await host.steer("video", { text: "say Never read" });
		const stopped = await host.cancel("video");
		expect(stopped.messages.at(-1)).toEqual({
			role: "user",
			text: "say Never read",
		});
		await start("recall");
		expect((await idle()).messages.at(-1)?.text).toContain("Never read");
	});

	test("stops at once, keeps what was said, and leaves nothing running", async () => {
		const { host, start, until, turn } = await setup();
		await start(`say ${"word ".repeat(400).trim()}`);
		await until(async () =>
			(await host.state("video")).messages[1]?.text.startsWith("word word"),
		);
		const before = Date.now();
		const stopped = await host.cancel("video");
		expect(Date.now() - before).toBeLessThan(2500);
		expect(stopped).toMatchObject({ running: false, error: null });
		expect(stopped.messages[1]?.text).toMatch(/^word word/);
		expect(stopped.messages[1]?.text.length).toBeLessThan(1500);
		expect(host.runningCount).toBe(0);
		expect((await turn("recall")).messages.at(-1)?.text).toContain("word word");
	});
});

describe.skipIf(!mac)("what a turn does", () => {
	test("is told by the name of each Fishcut tool, not as a shell command", async () => {
		const { turn, claude, at } = await setup();
		const seen: unknown[] = [];
		const cli = tool(
			"fishcut_cli",
			async (_id, params) => {
				seen.push(params);
				return saying("applied", { ok: true });
			},
			Type.Object({
				argv: Type.Array(Type.String()),
				stdin: Type.Optional(Type.String()),
			}),
		);
		const plan = tool(
			"timeline_plan",
			async (_id, params) => saying(JSON.stringify(params)),
			Type.Object({ at: Type.Number() }),
		);
		const failing = tool("undo", async () => {
			throw new Error("nothing to undo");
		});
		const picture = tool("reference_look", async () => ({
			content: [
				{ type: "text" as const, text: "one picture" },
				{
					type: "image" as const,
					data: Buffer.from("PICTURE BYTES").toString("base64"),
					mimeType: "image/png",
				},
			],
			details: {},
		}));
		const state = await turn(
			[
				`bash fishcut apply --label "a 'b'" '' '{"x": 1}'`,
				"bash printf 'the words' | fishcut production-file write brief.md",
				"bash for n in 1 2; do fishcut frames --at $n; done < script.txt",
				`bash fishcut tool timeline_plan '{"at": 3}'`,
				"bash echo '{\"at\": 4}' | fishcut tool timeline_plan -",
				"bash fishcut tool undo || echo it failed",
				"bash cat $(fishcut tool reference_look | sed -n 's/^Picture: \\([^ ]*\\) .*/\\1/p')",
				"bash fishcut tool",
				"bash echo plain",
				"recall",
			].join("\n"),
			undefined,
			[cli, plan, failing, picture, inspect],
		);
		expect(state.error).toBeNull();
		expect(seen).toEqual([
			{ argv: ["apply", "--label", "a 'b'", "", '{"x": 1}'] },
			{
				argv: ["production-file", "write", "brief.md"],
				stdin: "the words",
			},
			{ argv: ["frames", "--at", "1"] },
			{ argv: ["frames", "--at", "2"] },
		]);
		const known = state.messages.at(-1)?.text ?? "";
		expect(known).toMatch(/\{\\*"at\\*":3\}/);
		expect(known).toMatch(/\{\\*"at\\*":4\}/);
		expect(known).toMatch(/nothing to undo\\*nit failed/);
		expect(known).toContain("PICTURE BYTES");
		expect(known).toContain("project_inspect: The project_inspect tool");
		expect(
			state.actions?.map(({ tool, status, operation }) =>
				[tool, status, operation].filter(Boolean).join(" "),
			),
		).toEqual([
			"fishcut_cli done edit",
			"fishcut_cli done",
			"fishcut_cli done frames",
			"fishcut_cli done frames",
			"timeline_plan done",
			"timeline_plan done",
			"undo failed",
			"reference_look done",
			"bash done",
		]);
		expect(state.messages[0]?.steps).toBe(9);
		expect(claude.runs()[0]?.env.FISHCUT_DOOR).toBeUndefined();
		expect(existsSync(join(at.project, "brief.md"))).toBe(false);
	});

	test("stays in the project's sandbox, and a person answers for anything outside", async () => {
		const { at, turn, start, pending, answer, idle } = await setup();
		symlinkSync(join(at.outside, "secret.txt"), join(at.project, "link.txt"));
		const free = await turn(
			[
				"bash cat script.txt",
				"bash echo made > made.txt",
				`bash cat ${at.outside}/secret.txt`,
				`bash curl -sS -m 3 http://127.0.0.1:9/`,
				`read ${at.project}/script.txt`,
				`write ${at.project}/note.txt from claude`,
				`edit ${at.project}/note.txt from by`,
				`write ${at.project}/document.json broken`,
				"recall",
			].join("\n"),
		);
		const known = free.messages.at(-1)?.text ?? "";
		expect(known).toContain("Bash: PROJECT TEXT");
		expect(known).toContain("Operation not permitted");
		expect(known).not.toContain("OUTSIDE TEXT");
		expect(known).toContain("Read: PROJECT TEXT");
		expect(readFileSync(join(at.project, "made.txt"), "utf8")).toBe("made\n");
		expect(readFileSync(join(at.project, "note.txt"), "utf8")).toBe(
			"by claude",
		);
		expect(readFileSync(join(at.project, "document.json"), "utf8")).toBe(
			"DOCUMENT",
		);

		await start(`read ${at.project}/link.txt\nrecall`);
		const outside = await pending();
		expect(outside).toMatchObject({ kind: "read", why: "outside_project" });
		answer(outside, "decline");
		expect((await idle()).messages.at(-1)?.text).not.toContain("OUTSIDE TEXT");

		await start(`read ${at.project}/link.txt\nrecall`);
		answer(await pending(), "once");
		expect((await idle()).messages.at(-1)?.text).toContain("OUTSIDE TEXT");

		await start(`bash! cat ${at.outside}/secret.txt\nrecall`);
		const command = await pending();
		expect(command).toMatchObject({ kind: "command" });
		expect(JSON.stringify(command)).toContain("It needs the network");
		answer(command, "once");
		const { messages, actions } = await idle();
		expect(messages.at(-1)?.text).toContain("Bash: OUTSIDE TEXT");
		expect(actions?.at(-1)).toMatchObject({ tool: "bash", status: "done" });
	});

	test("is asked about in a subagent too, and only with the tools that are Fishcut's to give", async () => {
		const { at, start, pending, answer, idle, turn } = await setup();
		await start(`agent read ${at.outside}/secret.txt\nrecall`);
		answer(await pending(), "decline");
		const state = await idle();
		expect(state.messages.at(-1)?.text).not.toContain("OUTSIDE TEXT");
		expect(state.actions?.map(({ tool }) => tool)).toEqual(["subagent_run"]);
		const others = await turn(
			"use WebFetch\nuse mcp__other__send\nskill other:one\nrecall",
		);
		const known = others.messages.at(-1)?.text ?? "";
		expect(known).toContain("WebFetch is not part of Fishcut's AI 작업실.");
		expect(known).toContain("mcp__other__send is not part of");
		expect(known).toContain("Only the fishcut: skills are used here.");
	});

	test("ends when Claude Code did something without asking, and nothing it said after that stays", async () => {
		const { at, turn } = await setup();
		const { error, messages } = await turn(
			`unasked ${at.project}/script.txt\nsay Went on`,
		);
		expect(error).toContain("묻지 않고 도구를 실행해");
		expect(messages).toHaveLength(1);
	});

	test("and what it left running outside the sandbox ends when a person stops it", async () => {
		const sleeps = (pid: string) =>
			`sh -c 'trap "" HUP INT TERM; echo $$ > ${pid}; exec sleep 300' > /dev/null 2>&1 &`;
		for (const command of [
			// still running, and in a process group of its own, which the end of the command's group does not reach
			(pid: string) => `bash! set -m; ${sleeps(pid)} sleep 300`,
			// from a command that is done, while the turn goes on
			(pid: string) => `bash! ${sleeps(pid)}\nwait 30000`,
		]) {
			const { at, host, start, pending, answer, until } = await setup();
			const file = join(at.project, "pid");
			await start(command(file));
			answer(await pending(), "once");
			const left = await until(
				() => existsSync(file) && Number(readFileSync(file, "utf8")),
			);
			if (command(file).includes("wait"))
				await until(async () =>
					(await host.state("video")).actions?.some(
						({ tool, status }) => tool === "bash" && status === "done",
					),
				);
			const alive = () => {
				try {
					process.kill(left, 0);
					return true;
				} catch {
					return false;
				}
			};
			expect(alive()).toBe(true);
			await host.cancel("video");
			await until(() => !alive());
		}
	});
});

describe.skipIf(!mac)("a request", () => {
	test("goes on in the project it needed, with the person's words", async () => {
		const { claude, host, here, at, idle } = await setup();
		const created = join(at.root, "created");
		mkdirSync(created);
		const create = makeProjectCreateTool(() => "new-video");
		await host.prompt(
			"start",
			{
				text: 'bash fishcut tool project_create \'{"name":"x"}\'\nsay The project is there',
				model: "claude-code/fable",
				reference: "youtube:one",
			},
			workspacePiTools(at.data, [create]),
			DEFAULT_CONVERSATION,
			undefined,
			() => ({ tools: [inspect], ...here, cwd: created }),
			{ ...here, cwd: at.data },
		);
		expect((await idle("start")).created_project_id).toBe("new-video");
		const carried = await idle("new-video");
		const [, second] = claude.runs();
		expect(second?.cwd).toBe(created);
		const [first = "", notice = "", ...more] = told(claude.words());
		expect(more).toEqual([]);
		expect(first).toContain("the user attached the post youtube:one.");
		expect(notice).toContain("The project is there");
		// the words say "this post", so the new conversation is told which one they meant
		expect(notice).toContain("means the post youtube:one,");
		expect(notice).not.toContain("the user attached the post");
		expect(notice).toEndWith("do not create another project.");
		expect(notice).toContain("the project the user's request needs now exists");
		// the request stands once in the conversation
		expect(carried.messages.filter(({ role }) => role === "user")).toHaveLength(
			1,
		);
		expect(typed(claude.words())).toHaveLength(2);
	});

	test("from another device, or from a program with nobody there, is not Claude Code's", async () => {
		const { claude, start, here, host, at } = await setup();
		await expect(start("hello", {})).rejects.toMatchObject({
			status: 409,
			body: { code: "claude_code_this_computer" },
		});
		await expect(
			start("hello", { ...here, unattended: true }),
		).rejects.toMatchObject({
			status: 409,
			body: { code: "claude_code_needs_person" },
		});
		claude.set({ auth: { loggedIn: false } });
		await expect(start("hello")).rejects.toMatchObject({
			body: { code: "claude_code_signed_out" },
		});
		expect(claude.runs()).toEqual([]);
		expect((await host.state("video")).messages).toEqual([]);
		expect(existsSync(join(at.data, "claude-code"))).toBe(false);
	});

	test("in an analysis has Fishcut's tools and no file of this computer, and nothing is asked", async () => {
		const { at, turn, claude, host } = await setup();
		host.permissions.modes.setDefault("yolo");
		const state = await turn(
			[
				"bash fishcut tool project_inspect",
				`bash cat ${at.outside}/secret.txt ${at.project}/script.txt`,
				"bash! echo out",
				`read ${at.project}/script.txt`,
				`write ${at.project}/x.txt x`,
				"recall",
			].join("\n"),
			{ claudeCode: true, cwd: at.project },
		);
		const known = state.messages.at(-1)?.text ?? "";
		expect(known).toContain("a video of 12 s");
		expect(known).not.toMatch(/OUTSIDE TEXT|PROJECT TEXT|Bash: out/);
		expect(known).toContain("Write is not part of");
		expect(existsSync(join(at.project, "x.txt"))).toBe(false);
		const [run] = claude.runs();
		expect(run?.cwd).toBe(join(at.data, "claude-code"));
		expect(run?.args).not.toContain("--plugin-dir");
	});

	test("for a second look is one answer without tools or a record", async () => {
		const { host, turn, claude } = await setup();
		let answer = "";
		const review = tool("subagent_review", async (_id, _params, signal) => {
			answer = await host.runIsolatedReview(
				"video",
				{ prompt: "recall", content: "the script" },
				signal,
			);
			return saying(answer);
		});
		await turn("say Before\nbash fishcut tool subagent_review", undefined, [
			review,
		]);
		expect(answer).toContain("the script");
		expect(answer).not.toContain("Before");
		const args = claude.runs()[1]?.args ?? [];
		expect(args[args.indexOf("--tools") + 1]).toBe("");
		expect(args).toContain("--no-session-persistence");
	});
});
