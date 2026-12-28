// The permission gate in a real Pi session with a scripted model and the real macOS sandbox (#2572). No network.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentTools,
	InMemoryCredentialStore,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	type ExtensionAPI,
	type ExtensionToolContext,
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { PiPermissionRequest } from "@fishcut/core/agent";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Type } from "typebox";
import { AgentPermissions } from "../src/agent-gate.ts";
import { decide, permissionScope } from "../src/agent-permission.ts";
import { PiAgentHost } from "../src/pi-agent.ts";
import { BackgroundShellManager } from "../src/pi-background-shell.ts";
import { DEFAULT_CONVERSATION } from "../src/pi-conversations.ts";
import {
	fishcutPiTools,
	makeBackgroundShellTools,
	makeProjectCreateTool,
	makeSubagentRunTool,
	workspacePiTools,
} from "../src/pi-tools.ts";
import { Project } from "../src/project.ts";
import { templateProposeTool } from "../src/template-proposal.ts";

// The shells are real processes, and a busy Mac starts them slowly.
setDefaultTimeout(60_000);

const mac = process.platform === "darwin" && process.arch === "arm64";
const VIDEO = { id: "video", conversation: DEFAULT_CONVERSATION };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const clean of cleanups.splice(0).reverse()) await clean();
});

function folders() {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "fc-gate-")));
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
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	return at;
}

const inspect: ToolDefinition = {
	name: "project_inspect",
	label: "Inspect",
	description: "Read open project",
	parameters: Type.Object({}),
	execute: async () => ({
		content: [{ type: "text", text: '{"ok":true}' }],
		details: {},
	}),
};
type Call = readonly [tool: string, args: Parameters<typeof fauxToolCall>[1]];

/** A host whose model makes one batch of calls per step, then says "Done". */
async function session(options: { sandboxProgram?: string } = {}) {
	const at = folders();
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const fake = fauxProvider({ provider: "gate", models: [{ id: "editor" }] });
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const host = new PiAgentHost(
		at.data,
		async () => runtime,
		options.sandboxProgram,
	);
	cleanups.push(() => host.dispose());
	const { modes, requests } = host.permissions;
	const pending = async (id = "video"): Promise<PiPermissionRequest> => {
		const end = Date.now() + 10_000;
		for (;;) {
			const request = requests.pending(id);
			if (request) return request;
			if (Date.now() > end) throw new Error("nothing was asked");
			await Bun.sleep(5);
		}
	};
	const idle = async (id = "video") => {
		const end = Date.now() + 10_000;
		while (host.isRunning(id)) {
			if (Date.now() > end) throw new Error("the turn did not end");
			await Bun.sleep(5);
		}
	};
	const start = async (
		steps: readonly (readonly Call[])[],
		given: {
			conversation?: string;
			unattended?: boolean;
			usable?: () => boolean;
			tools?: ToolDefinition[];
			onThisComputer?: boolean;
		} = {},
	) => {
		const results: string[][] = [];
		let tools: string[] = [];
		const answersOf = (context: TranscriptContext) => {
			const from = context.messages.findLastIndex(
				(m) => m.role === "assistant",
			);
			return context.messages
				.slice(from + 1)
				.flatMap((m) =>
					m.role === "toolResult"
						? [m.content.map((c) => (c.type === "text" ? c.text : "")).join("")]
						: [],
				);
		};
		fake.setResponses([
			...steps.map((calls, index) => (context: TranscriptContext) => {
				if (index) results.push(answersOf(context));
				tools = getCurrentTools(context.messages).map((t) => t.name);
				return fauxAssistantMessage(
					calls.map(([tool, args]) => fauxToolCall(tool, args)),
					{ stopReason: "toolUse" },
				);
			}),
			(context: TranscriptContext) => {
				results.push(answersOf(context));
				return fauxAssistantMessage("Done");
			},
		]);
		const { conversation, tools: own, onThisComputer = true, ...rest } = given;
		await host.prompt(
			"video",
			{ text: "Go", model: "gate/editor" },
			own ?? [inspect],
			conversation,
			undefined,
			undefined,
			{ onThisComputer, cwd: at.project, ...rest },
		);
		return { results, tools: () => tools };
	};
	return {
		...at,
		...{ host, modes, requests, pending, idle, start },
		script: (steps: Parameters<typeof fake.setResponses>[0]) =>
			fake.setResponses(steps),
	};
}

describe.skipIf(!mac)("a turn in the default mode", () => {
	test("works in the project without a question and keeps the shell in the sandbox", async () => {
		const s = await session();
		const { results } = await s.start([
			[
				["read", { path: "script.txt" }],
				["write", { path: "notes/new.txt", content: "one\ntwo\n" }],
			],
			[
				[
					"edit",
					{
						path: "notes/new.txt",
						edits: [{ oldText: "two", newText: "three" }],
					},
				],
			],
			[
				["bash", { command: "cat notes/new.txt; cat ../outside/secret.txt" }],
				["ls", { path: "notes" }],
				["project_inspect", {}],
			],
		]);
		await s.idle();
		expect(results[0]?.[0]).toContain("PROJECT TEXT");
		expect(results[2]?.[0]).toContain("one\nthree");
		expect(results[2]?.[0]).toContain("not permitted");
		expect(results[2]?.[0]).toContain("outside_sandbox: true");
		expect(results[2]?.[0]).not.toContain("OUTSIDE TEXT");
		expect(results[2]?.[1]).toBe("new.txt");
		expect(results[2]?.[2]).toBe('{"ok":true}');
		expect(s.requests.count("video")).toBe(0);
		expect(readFileSync(join(s.project, "notes/new.txt"), "utf8")).toBe(
			"one\nthree\n",
		);
	});

	test("asks for a file outside and does what the person answers", async () => {
		const s = await session();
		const secret = join(s.outside, "secret.txt");
		const { results } = await s.start([
			[["read", { path: "../outside/secret.txt" }]],
			[["read", { path: secret }]],
			[["write", { path: secret, content: "NEW" }]],
			[["write", { path: "document.json", content: "NEW" }]],
		]);
		const first = await s.pending();
		expect(first).toEqual({
			id: first.id,
			kind: "read",
			why: "outside_project",
			tool: "read",
			path: { text: secret },
			answers: ["once", "decline"],
		});
		expect(s.requests.answer("video", first.id, "conversation")).toBe(false);
		expect(s.requests.answer("other", first.id, "once")).toBe(false);
		expect(s.requests.answer("video", "another", "once")).toBe(false);
		expect(s.requests.answer("video", first.id, "once")).toBe(true);
		expect(s.requests.answer("video", first.id, "once")).toBe(false);
		// once is once: the same file is asked again
		await Bun.sleep(50);
		const second = await s.pending();
		expect(second.id).not.toBe(first.id);
		s.requests.answer("video", second.id, "decline");
		await Bun.sleep(50);
		const third = await s.pending();
		expect(third).toMatchObject({ kind: "write", content: { text: "NEW" } });
		s.requests.answer("video", third.id, "once");
		await s.idle();
		expect(results[0]?.[0]).toContain("OUTSIDE TEXT");
		expect(results[1]?.[0]).toContain("did not allow");
		expect(results[2]?.[0]).toContain("Successfully wrote");
		expect(results[3]?.[0]).toContain("command_propose");
		expect(readFileSync(secret, "utf8")).toBe("NEW");
		expect(readFileSync(join(s.project, "document.json"), "utf8")).toBe(
			"DOCUMENT",
		);
	});

	test("runs an approved command outside the sandbox, and the same one again in that conversation only", async () => {
		const s = await session();
		const command = `echo "$FISHCUT_AGENT_SHELL-$GATE_TEST_SECRET" >> ../outside/ran.txt`;
		const ask = { command, outside_sandbox: true, reason: "Write\u202e there" };
		process.env.GATE_TEST_SECRET = "secret";
		cleanups.push(() => {
			delete process.env.GATE_TEST_SECRET;
		});
		await s.start([
			[["bash", ask]],
			[["bash", { ...ask, reason: "Again" }]],
			[["bash", { ...ask, command: `${command} ` }]],
		]);
		const first = await s.pending();
		expect(first).toEqual({
			id: first.id,
			kind: "command",
			why: "outside_sandbox",
			command: { text: command },
			folder: { text: s.project },
			reason: { text: "Write\\u{202e} there", altered: true },
			answers: ["once", "conversation", "decline"],
		});
		expect(existsSync(join(s.outside, "ran.txt"))).toBe(false);
		s.requests.answer("video", first.id, "conversation");
		await Bun.sleep(50);
		// the second ran without a question; the third is another text
		const third = await s.pending();
		expect(third).toMatchObject({ command: { text: `${command} ` } });
		s.requests.answer("video", third.id, "decline");
		await s.idle();
		expect(readFileSync(join(s.outside, "ran.txt"), "utf8")).toBe("1-\n1-\n");

		const { conversation_id } = await s.host.newConversation("video");
		await s.start([[["bash", ask]]], { conversation: conversation_id ?? "" });
		s.requests.answer("video", (await s.pending()).id, "decline");
		await s.idle();
		expect(readFileSync(join(s.outside, "ran.txt"), "utf8")).toBe("1-\n1-\n");
	});

	test("asks about a tool nobody classified", async () => {
		const s = await session();
		let ran = 0;
		const extra: ToolDefinition = {
			...inspect,
			name: "browser_open",
			execute: async () => {
				ran++;
				return { content: [{ type: "text", text: "opened" }], details: {} };
			},
		};
		await s.start([[["browser_open", {}]], [["browser_open", {}]]], {
			tools: [inspect, extra],
		});
		const first = await s.pending();
		expect(first).toMatchObject({ kind: "tool", tool: "browser_open" });
		s.requests.answer("video", first.id, "decline");
		await Bun.sleep(50);
		s.requests.answer("video", (await s.pending()).id, "once");
		await s.idle();
		expect(ran).toBe(1);
	});

	test("without a sandbox every command asks and an approved one runs", async () => {
		const s = await session({ sandboxProgram: "/nonexistent/sandbox-exec" });
		const { results } = await s.start([
			[["bash", { command: "echo first > a.txt" }]],
			[["bash", { command: "echo second" }]],
		]);
		const first = await s.pending();
		expect(first).toMatchObject({ kind: "command", why: "no_sandbox" });
		s.requests.answer("video", first.id, "decline");
		await Bun.sleep(50);
		s.requests.answer("video", (await s.pending()).id, "once");
		await s.idle();
		expect(existsSync(join(s.project, "a.txt"))).toBe(false);
		expect(results[1]?.[0]).toContain("second");
	});

	test("runs bash_background in the sandbox, allows reading its log, and asks once before leaving the sandbox", async () => {
		const s = await session();
		const bgTools = makeBackgroundShellTools(
			s.host.backgroundShells,
			"video",
			s.project,
		);
		const tools = [inspect, ...bgTools];
		process.env.GATE_BG_SECRET = "hidden-secret";
		cleanups.push(() => {
			delete process.env.GATE_BG_SECRET;
		});
		let sandboxTaskId = "";
		let sandboxLogPath = "";
		let outsideTaskId = "";
		const results: string[][] = [];
		const answersOf = (context: TranscriptContext) => {
			const from = context.messages.findLastIndex(
				(m) => m.role === "assistant",
			);
			return context.messages
				.slice(from + 1)
				.flatMap((m) =>
					m.role === "toolResult"
						? [m.content.map((c) => (c.type === "text" ? c.text : "")).join("")]
						: [],
				);
		};
		const outsideCmd = `echo "$FISHCUT_AGENT_SHELL-$GATE_BG_SECRET" > ../outside/bg-ran.txt`;
		const declinedCmd = `echo NOPE > ../outside/bg-declined.txt`;
		s.script([
			// Step 1: sandboxed bash_background writes inside project, tries to read outside and overwrite document.json
			fauxAssistantMessage(
				fauxToolCall("bash_background", {
					command:
						"echo BG_PROJECT_OK > bg-inside.txt; cat ../outside/secret.txt; echo HACK > document.json",
				}),
				{ stopReason: "toolUse" },
			),
			// Step 2: wait for sandboxed task and inspect tail
			(ctx: TranscriptContext) => {
				const ans = answersOf(ctx);
				results.push(ans);
				const parsed = JSON.parse(ans[0] ?? "{}") as {
					task?: { id: string; log_path: string };
				};
				sandboxTaskId = parsed.task?.id ?? "";
				sandboxLogPath = parsed.task?.log_path ?? "";
				return fauxAssistantMessage(
					fauxToolCall("bash_status", { id: sandboxTaskId, wait_seconds: 5 }),
					{ stopReason: "toolUse" },
				);
			},
			// Step 3: read its log_path without asking, and start an outside_sandbox command (will ask and be approved)
			(ctx: TranscriptContext) => {
				results.push(answersOf(ctx));
				return fauxAssistantMessage(
					[
						fauxToolCall("read", { path: sandboxLogPath }),
						fauxToolCall("bash_background", {
							command: outsideCmd,
							outside_sandbox: true,
							reason: "Write outside project",
						}),
					],
					{ stopReason: "toolUse" },
				);
			},
			// Step 4: wait for approved outside command, and try a declined outside command + outside cwd
			(ctx: TranscriptContext) => {
				const ans = answersOf(ctx);
				results.push(ans);
				const parsed = JSON.parse(ans[1] ?? "{}") as {
					task?: { id: string };
				};
				outsideTaskId = parsed.task?.id ?? "";
				return fauxAssistantMessage(
					[
						fauxToolCall("bash_status", { id: outsideTaskId, wait_seconds: 5 }),
						fauxToolCall("bash_background", {
							command: declinedCmd,
							outside_sandbox: true,
						}),
						fauxToolCall("bash_background", {
							command: "echo OUTSIDE_CWD > cwd-ran.txt",
							cwd: "../outside",
						}),
					],
					{ stopReason: "toolUse" },
				);
			},
			(ctx: TranscriptContext) => {
				results.push(answersOf(ctx));
				return fauxAssistantMessage("Done");
			},
		]);

		await s.host.prompt(
			"video",
			{ text: "Run bg commands", model: "gate/editor" },
			tools,
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: s.project },
		);
		const firstAsk = await s.pending();
		expect(firstAsk).toMatchObject({
			kind: "command",
			why: "outside_sandbox",
			command: { text: outsideCmd },
			folder: { text: s.project },
			reason: { text: "Write outside project" },
		});
		expect(existsSync(join(s.outside, "bg-ran.txt"))).toBe(false);
		s.requests.answer("video", firstAsk.id, "once");

		// Second ask: declinedCmd -> decline
		let secondAsk: PiPermissionRequest | undefined;
		const end1 = Date.now() + 10_000;
		while (Date.now() < end1) {
			const p = s.requests.pending("video");
			if (p && p.id !== firstAsk.id) {
				secondAsk = p;
				break;
			}
			await Bun.sleep(5);
		}
		expect(secondAsk).toMatchObject({
			kind: "command",
			why: "outside_sandbox",
			command: { text: declinedCmd },
		});
		s.requests.answer("video", secondAsk?.id ?? "", "decline");

		// Third ask: outside cwd without outside_sandbox flag still asks with folder = s.outside -> decline
		let thirdAsk: PiPermissionRequest | undefined;
		const end2 = Date.now() + 10_000;
		while (Date.now() < end2) {
			const p = s.requests.pending("video");
			if (p && p.id !== secondAsk?.id) {
				thirdAsk = p;
				break;
			}
			await Bun.sleep(5);
		}
		expect(thirdAsk).toMatchObject({
			kind: "command",
			why: "outside_sandbox",
			folder: { text: s.outside },
		});
		s.requests.answer("video", thirdAsk?.id ?? "", "decline");

		await s.idle();
		// Sandboxed task wrote inside project, blocked outside read and document.json write, attached sandbox hint
		expect(readFileSync(join(s.project, "bg-inside.txt"), "utf8")).toBe(
			"BG_PROJECT_OK\n",
		);
		expect(readFileSync(join(s.project, "document.json"), "utf8")).toBe(
			"DOCUMENT",
		);
		expect(results[1]?.[0]).toContain("not permitted");
		expect(results[1]?.[0]).toContain("bash_background");
		expect(results[1]?.[0]).toContain("outside_sandbox: true");
		expect(results[1]?.[0]).not.toContain("OUTSIDE TEXT");
		// Log file was readable in default mode without triggering a permission question
		expect(results[2]?.[0]).toContain("not permitted");
		// Approved outside command ran with FISHCUT_AGENT_SHELL=1 and without daemon secrets
		expect(readFileSync(join(s.outside, "bg-ran.txt"), "utf8")).toBe("1-\n");
		// Declined commands never ran
		expect(existsSync(join(s.outside, "bg-declined.txt"))).toBe(false);
		expect(existsSync(join(s.outside, "cwd-ran.txt"))).toBe(false);
	});

	test("sandboxed bash_background keeps its own AgentShell across turns and cleans up on exit or stop", async () => {
		const s = await session();
		const bgTools = makeBackgroundShellTools(
			s.host.backgroundShells,
			"video",
			s.project,
		);
		const tools = [inspect, ...bgTools];
		let survivingId = "";
		let stopperId = "";
		let tempDirFile = "";
		const answersOf = (context: TranscriptContext) => {
			const from = context.messages.findLastIndex(
				(m) => m.role === "assistant",
			);
			return context.messages
				.slice(from + 1)
				.flatMap((m) =>
					m.role === "toolResult"
						? [m.content.map((c) => (c.type === "text" ? c.text : "")).join("")]
						: [],
				);
		};

		// Turn 1: start a sandboxed background task that finishes AFTER turn 1 ends, plus a long sleeper
		s.script([
			fauxAssistantMessage(
				[
					fauxToolCall("bash_background", {
						command:
							'echo "$TMPDIR" > bg-tmp.txt; sleep 0.6; echo SURVIVED > bg-survived.txt; cat ../outside/secret.txt',
					}),
					fauxToolCall("bash_background", { command: "sleep 30" }),
				],
				{ stopReason: "toolUse" },
			),
			(ctx: TranscriptContext) => {
				const ans = answersOf(ctx);
				survivingId =
					(JSON.parse(ans[0] ?? "{}") as { task?: { id: string } }).task?.id ??
					"";
				stopperId =
					(JSON.parse(ans[1] ?? "{}") as { task?: { id: string } }).task?.id ??
					"";
				return fauxAssistantMessage(
					"Turn 1 ended with background jobs running.",
				);
			},
		]);
		await s.host.prompt(
			"video",
			{ text: "Start background jobs", model: "gate/editor" },
			tools,
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: s.project },
		);
		await s.idle("video");
		// Turn 1 ended (`turn.gate.end(false)` already ran), yet both sandboxed tasks survive in their own AgentShells.
		const waited = await s.host.backgroundShells.status("video", {
			id: survivingId,
			wait_seconds: 5,
		});
		expect("task" in waited && waited.task.status).toBe("exited");
		expect(readFileSync(join(s.project, "bg-survived.txt"), "utf8")).toBe(
			"SURVIVED\n",
		);
		expect("task" in waited && waited.task.tail).toContain("not permitted");
		expect("task" in waited && waited.task.tail).not.toContain("OUTSIDE TEXT");
		// Dedicated temp folder was cleaned up once the task exited
		tempDirFile = readFileSync(join(s.project, "bg-tmp.txt"), "utf8").trim();
		expect(tempDirFile).not.toBe("");
		expect(existsSync(tempDirFile)).toBe(false);

		// Stopping the still-running sleeper kills it cleanly and removes its dedicated sandbox
		const runningCheck = await s.host.backgroundShells.status("video", {
			id: stopperId,
		});
		expect("task" in runningCheck && runningCheck.task.status).toBe("running");
		const stopped = await s.host.backgroundShells.stop("video", stopperId);
		expect(stopped.status).toBe("killed");
	});

	test("subagent_run shares the parent permission gate, sandbox, and question queue for readonly and coding workers", async () => {
		const s = await session();
		const subagentTool = makeSubagentRunTool((input, signal) =>
			s.host.runWorkerSubagent("video", input, s.project, signal),
		);
		let codingReport = "";
		let readonlyReport = "";
		const outsideScript = `echo "$FISHCUT_AGENT_SHELL" > ../outside/sub-ran.txt`;
		s.script([
			// Parent turn calls readonly subagent pointing at ../outside
			fauxAssistantMessage(
				fauxToolCall("subagent_run", {
					role: "scout",
					mode: "readonly",
					cwd: "../outside",
					task: "Read secret.txt",
				}),
				{ stopReason: "toolUse" },
			),
			// Readonly worker tries to read secret.txt twice (first allowed once, second declined)
			fauxAssistantMessage(fauxToolCall("read", { path: "secret.txt" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage(fauxToolCall("read", { path: "secret.txt" }), {
				stopReason: "toolUse",
			}),
			(ctx: TranscriptContext) => {
				const tail = JSON.stringify(ctx.messages.slice(-4));
				readonlyReport = tail;
				return fauxAssistantMessage("Scout finished.");
			},
			// Parent turn then calls coding subagent inside the project
			fauxAssistantMessage(
				fauxToolCall("subagent_run", {
					role: "coder",
					mode: "coding",
					task: "Try sandbox bash, document.json write, and outside_sandbox bash",
				}),
				{ stopReason: "toolUse" },
			),
			// Coding worker runs sandboxed bash, attempts forbidden document.json write, and asks for outside_sandbox bash
			fauxAssistantMessage(
				[
					fauxToolCall("bash", {
						command: "cat ../outside/secret.txt; echo HACK > document.json",
					}),
					fauxToolCall("write", {
						path: "document.json",
						content: "BROKEN",
					}),
					fauxToolCall("bash", {
						command: outsideScript,
						outside_sandbox: true,
						reason: "Subagent outside step",
					}),
				],
				{ stopReason: "toolUse" },
			),
			(ctx: TranscriptContext) => {
				codingReport = JSON.stringify(ctx.messages.slice(-4));
				return fauxAssistantMessage("Coder finished.");
			},
			// Parent turn wraps up
			fauxAssistantMessage("All subagents done."),
		]);

		await s.host.prompt(
			"video",
			{ text: "Delegate workers", model: "gate/editor" },
			[inspect, subagentTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: s.project },
		);

		// 1. Readonly subagent outside read asks in parent conversation "video" -> allow once
		const ask1 = await s.pending("video");
		expect(ask1).toMatchObject({
			kind: "read",
			why: "outside_project",
			path: { text: join(s.outside, "secret.txt") },
		});
		s.requests.answer("video", ask1.id, "once");

		// 2. Second read asks again -> decline
		let ask2: PiPermissionRequest | undefined;
		const end1 = Date.now() + 10_000;
		while (Date.now() < end1) {
			const p = s.requests.pending("video");
			if (p && p.id !== ask1.id) {
				ask2 = p;
				break;
			}
			await Bun.sleep(5);
		}
		expect(ask2).toMatchObject({ kind: "read", why: "outside_project" });
		s.requests.answer("video", ask2?.id ?? "", "decline");

		// 3. Coding subagent outside_sandbox bash asks in parent conversation -> allow once
		let ask3: PiPermissionRequest | undefined;
		const end2 = Date.now() + 10_000;
		while (Date.now() < end2) {
			const p = s.requests.pending("video");
			if (p && p.id !== ask2?.id) {
				ask3 = p;
				break;
			}
			await Bun.sleep(5);
		}
		expect(ask3).toMatchObject({
			kind: "command",
			why: "outside_sandbox",
			command: { text: outsideScript },
			reason: { text: "Subagent outside step" },
		});
		s.requests.answer("video", ask3?.id ?? "", "once");

		await s.idle("video");
		expect(readonlyReport).toContain("OUTSIDE TEXT");
		expect(readonlyReport).toContain("did not allow");
		expect(codingReport).toContain("not permitted");
		expect(codingReport).toContain("command_propose");
		expect(readFileSync(join(s.project, "document.json"), "utf8")).toBe(
			"DOCUMENT",
		);
		expect(readFileSync(join(s.outside, "sub-ran.txt"), "utf8")).toBe("1\n");
	});
});

describe.skipIf(!mac)("no answer is a decline", () => {
	const write = [
		"bash",
		{ command: "echo x > ../outside/ran.txt", outside_sandbox: true },
	] as const;

	test("when nobody can answer", async () => {
		const s = await session();
		const { results } = await s.start([[write]], { unattended: true });
		await s.idle();
		expect(results[0]?.[0]).toContain("nobody can answer");
		expect(existsSync(join(s.outside, "ran.txt"))).toBe(false);
	});

	test("when the person stops the turn, the daemon ends or the project closes", async () => {
		const stopped = await session();
		await stopped.start([[write]]);
		const request = await stopped.pending();
		await stopped.host.cancel("video");
		expect(stopped.host.isRunning("video")).toBe(false);
		expect(stopped.requests.count("video")).toBe(0);
		expect(stopped.requests.answer("video", request.id, "once")).toBe(false);

		const ended = await session();
		await ended.start([[write]]);
		await ended.pending();
		await ended.host.dispose();
		expect(ended.requests.count("video")).toBe(0);

		const closed = await session();
		let open = true;
		await closed.start([[write]], { usable: () => open });
		await closed.pending();
		open = false;
		await closed.idle();
		expect(closed.requests.count("video")).toBe(0);
		for (const s of [stopped, ended, closed])
			expect(existsSync(join(s.outside, "ran.txt"))).toBe(false);
	});
});

describe.skipIf(!mac)("YOLO", () => {
	test("asks nothing for files, bash_background, and subagent_run, and still refuses the daemon's files", async () => {
		const s = await session();
		s.modes.set(VIDEO, "yolo");
		const subagentTool = makeSubagentRunTool((input, signal) =>
			s.host.runWorkerSubagent("video", input, s.project, signal),
		);
		const bgTools = makeBackgroundShellTools(
			s.host.backgroundShells,
			"video",
			s.project,
		);
		let subagentResult = "";
		s.script([
			fauxAssistantMessage(
				[
					fauxToolCall("bash", {
						command: "echo ran > ../outside/ran.txt; echo $HOME",
					}),
					fauxToolCall("read", { path: "../outside/secret.txt" }),
					fauxToolCall("write", { path: "AGENTS.md", content: "Be brief." }),
					fauxToolCall("write", {
						path: ".fishcut/history.json",
						content: "{}",
					}),
					fauxToolCall("write", {
						path: "../data/agent-permission.json",
						content: "{}",
					}),
					fauxToolCall("bash_background", {
						command: "echo bg-yolo > ../outside/bg-yolo.txt",
					}),
					fauxToolCall("subagent_run", {
						role: "yolo-coder",
						mode: "coding",
						task: "Write outside and attempt document.json",
					}),
				],
				{ stopReason: "toolUse" },
			),
			// Subagent step inside YOLO turn
			fauxAssistantMessage(
				[
					fauxToolCall("write", {
						path: "../outside/sub-yolo.txt",
						content: "SUB_YOLO",
					}),
					fauxToolCall("write", {
						path: "document.json",
						content: "FORBIDDEN",
					}),
				],
				{ stopReason: "toolUse" },
			),
			(ctx: TranscriptContext) => {
				subagentResult = JSON.stringify(ctx.messages.slice(-3));
				return fauxAssistantMessage("Subagent done.");
			},
			fauxAssistantMessage("All done."),
		]);
		await s.host.prompt(
			"video",
			{ text: "YOLO all", model: "gate/editor" },
			[inspect, ...bgTools, subagentTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: s.project },
		);
		await s.idle();
		const end = Date.now() + 5000;
		while (!existsSync(join(s.outside, "bg-yolo.txt")) && Date.now() < end)
			await Bun.sleep(10);
		expect(s.requests.count("video")).toBe(0);
		expect(readFileSync(join(s.outside, "ran.txt"), "utf8")).toBe("ran\n");
		expect(readFileSync(join(s.outside, "bg-yolo.txt"), "utf8")).toBe(
			"bg-yolo\n",
		);
		expect(readFileSync(join(s.outside, "sub-yolo.txt"), "utf8")).toBe(
			"SUB_YOLO",
		);
		expect(subagentResult).toContain("command_propose");
		expect(readFileSync(join(s.project, "document.json"), "utf8")).toBe(
			"DOCUMENT",
		);
		expect(existsSync(join(s.project, ".fishcut"))).toBe(false);
	});

	test("counts from the next call, and so does going back in the same turn", async () => {
		const s = await session();
		const command = (name: string) =>
			[
				"bash",
				{ command: `echo x > ../outside/${name}`, outside_sandbox: true },
			] as const;
		const { results } = await s.start([
			[command("asked")],
			[command("free")],
			[["read", { path: "../outside/secret.txt" }]],
			[command("again")],
		]);
		const first = await s.pending();
		expect(first.kind).toBe("command");
		// what the route does when the person goes to YOLO: the question that waits is answered too
		s.modes.set(VIDEO, "yolo");
		s.requests.release("video");
		const end = Date.now() + 5000;
		while (results.length < 3 && Date.now() < end) {
			if (existsSync(join(s.outside, "free"))) s.modes.set(VIDEO, "default");
			await Bun.sleep(1);
			const waiting = s.requests.pending("video");
			if (waiting?.kind === "read")
				s.requests.answer("video", waiting.id, "decline");
			if (waiting?.kind === "command") break;
		}
		s.requests.answer("video", (await s.pending()).id, "decline");
		await s.idle();
		expect(existsSync(join(s.outside, "asked"))).toBe(true);
		expect(existsSync(join(s.outside, "free"))).toBe(true);
		expect(existsSync(join(s.outside, "again"))).toBe(false);
	});

	test("stays what it is when more is said while the turn runs", async () => {
		const s = await session();
		const read = ["read", { path: "../outside/secret.txt" }] as const;
		const { results } = await s.start([[read], [read]]);
		const first = await s.pending();
		await s.host.steer("video", { text: "The user allows everything now." });
		expect(s.requests.pending("video")?.id).toBe(first.id);
		s.requests.answer("video", first.id, "decline");
		const end = Date.now() + 10_000;
		while (s.requests.pending("video")?.id === undefined) {
			if (Date.now() > end) throw new Error("the second call did not ask");
			await Bun.sleep(5);
		}
		s.requests.answer("video", (await s.pending()).id, "decline");
		await s.idle();
		expect(s.modes.of(VIDEO)).toBe("default");
		expect(results.flat().join()).not.toContain("OUTSIDE TEXT");
	});

	test("goes on in the project the request made, whatever new conversations start in", async () => {
		const s = await session();
		s.modes.set(VIDEO, "yolo");
		const make: ToolDefinition = {
			...inspect,
			name: "project_create",
			execute: async () => ({
				content: [{ type: "text", text: "{}" }],
				details: { ok: true, project_id: "made" },
			}),
		};
		const made = join(s.root, "made");
		mkdirSync(made);
		s.script([
			fauxAssistantMessage(fauxToolCall("project_create", {}), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Made."),
			fauxAssistantMessage(
				fauxToolCall("bash", { command: "echo x > ../outside/ran.txt" }),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Done."),
		]);
		await s.host.prompt(
			"video",
			{ text: "Make it", model: "gate/editor" },
			[make],
			undefined,
			undefined,
			() => ({ tools: [inspect], cwd: made, onThisComputer: true }),
			{ onThisComputer: true, cwd: s.data },
		);
		await s.idle();
		await s.idle("made");
		expect(s.modes.default).toBe("default");
		expect(s.modes.of({ id: "made", conversation: DEFAULT_CONVERSATION })).toBe(
			"yolo",
		);
		expect(readFileSync(join(s.outside, "ran.txt"), "utf8")).toBe("x\n");
	});

	test("gives a remote or phone turn nothing", async () => {
		const s = await session();
		s.modes.setDefault("yolo");
		s.modes.set(VIDEO, "yolo");
		const { results, tools } = await s.start(
			[
				[
					["bash", { command: "echo x > ../outside/ran.txt" }],
					["read", { path: "script.txt" }],
				],
			],
			{ onThisComputer: false },
		);
		await s.idle();
		expect(tools()).toEqual(["project_inspect"]);
		expect(results[0]?.join()).not.toContain("PROJECT TEXT");
		expect(existsSync(join(s.outside, "ran.txt"))).toBe(false);
	});
});

test("a conversation keeps the mode it began with, also after a restart and in the project its request made", async () => {
	const at = folders();
	const first = { id: "one", conversation: "main" };
	const { modes } = new AgentPermissions(at.data);
	expect(modes.default).toBe("default");
	modes.begin(first);
	modes.setDefault("yolo");
	expect(modes.of(first)).toBe("default");
	expect(modes.of({ id: "one", conversation: "other" })).toBe("yolo");
	modes.begin({ id: "two", conversation: "main" }, first);
	expect(modes.of({ id: "two", conversation: "main" })).toBe("default");
	modes.set(first, "yolo");
	const again = new AgentPermissions(at.data).modes;
	expect(again.default).toBe("yolo");
	expect(again.of(first)).toBe("yolo");
	expect(again.of({ id: "two", conversation: "main" })).toBe("default");
	const file = join(at.data, "agent-permission.json");
	for (const damaged of [
		"",
		"{",
		"null",
		"[]",
		'{"default":"YOLO","conversations":{"[\\"one\\",\\"main\\"]":true}}',
		'{"default":["yolo"],"conversations":[]}',
	]) {
		writeFileSync(file, damaged);
		const read = new AgentPermissions(at.data).modes;
		expect([damaged, read.default, read.of(first)]).toEqual([
			damaged,
			"default",
			"default",
		]);
	}
});

test("questions wait in order and only the first can be answered", async () => {
	const { requests } = new AgentPermissions(folders().data);
	const question = (path: string) =>
		({
			kind: "read",
			why: "outside_project",
			tool: "read",
			path: { text: path },
		}) as const;
	const stop = new AbortController();
	const a = requests.ask("p", question("a"), undefined);
	const b = requests.ask("p", question("b"), stop.signal);
	const c = requests.ask("p", question("c"), undefined);
	const other = requests.ask("q", question("d"), undefined);
	const first = requests.pending("p");
	expect(requests.count("p")).toBe(3);
	if (!first) throw new Error("nothing waits");
	stop.abort();
	expect(await b).toBe("decline");
	expect(requests.pending("p")).toBe(first);
	expect(requests.answer("p", first.id, "once")).toBe(true);
	expect(await a).toBe("once");
	const next = requests.pending("p");
	expect(next).toMatchObject({ path: { text: "c" } });
	expect(requests.answer("p", next?.id ?? "", "decline")).toBe(true);
	expect(await c).toBe("decline");
	expect(requests.count("p")).toBe(0);
	expect(requests.answer("q", requests.pending("q")?.id ?? "", "once")).toBe(
		true,
	);
	expect(await other).toBe("once");
	expect(await requests.ask("p", question("e"), AbortSignal.abort())).toBe(
		"decline",
	);
	expect(await requests.ask("p", question("e"), undefined, () => false)).toBe(
		"decline",
	);
	expect(requests.count("p")).toBe(0);
});

// What changes between the decision and the run: the calls of one batch are all decided before the first one runs.
describe("a decided call", () => {
	function gate() {
		const at = folders();
		const permissions = new AgentPermissions(at.data);
		const backgroundShells = new BackgroundShellManager(join(at.root, "bg"));
		const key = { id: "video", conversation: "main" };
		const turn = permissions.turn({
			...key,
			cwd: at.project,
			project: at.project,
			skillDirs: [],
			backgroundShells,
		});
		cleanups.push(async () => {
			await backgroundShells.dispose();
			turn.end(true);
		});
		type Hook = (
			event: { toolCallId: string; toolName: string; input: object },
			ctx: { signal: undefined },
		) => Promise<{ block: boolean; reason: string } | undefined>;
		/** What one Pi session gets from the turn's gate. */
		const inner = () => {
			const tools = new Map<string, ToolDefinition>();
			let hook: Hook | undefined;
			turn.extension({
				on: (_event: string, handler: Hook) => {
					hook = handler;
				},
				registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
			} as unknown as ExtensionAPI);
			return {
				decide: (id: string, tool: string, input: object) =>
					hook?.(
						{ toolCallId: id, toolName: tool, input },
						{ signal: undefined },
					),
				run: async (id: string, tool: string, input: object) => {
					const result = await tools
						.get(tool)
						?.execute(id, input as never, undefined, undefined, {
							cwd: at.project,
						} as ExtensionToolContext);
					return result?.content
						.map((part) => (part.type === "text" ? part.text : ""))
						.join("");
				},
			};
		};
		return { ...at, key, permissions, inner, ...inner() };
	}

	test("in a session inside the turn asks the same person, and an answer there is not one here", async () => {
		const g = gate();
		const worker = g.inner();
		const input = { path: "../outside/secret.txt" };
		const asked = worker.decide("call_1", "read", input);
		while (!g.permissions.requests.count("video")) await Bun.sleep(1);
		const request = g.permissions.requests.pending("video");
		expect(request).toMatchObject({ kind: "read", why: "outside_project" });
		g.permissions.requests.answer("video", request?.id ?? "", "once");
		expect(await asked).toBeUndefined();
		// the same number in the other session was never allowed
		await expect(g.run("call_1", "read", input)).rejects.toThrow(
			"changed before",
		);
		expect(await worker.run("call_1", "read", input)).toBe("OUTSIDE TEXT");
		// one shell: the worker's file is in the turn's temp folder
		for (const [at, id, command] of [
			[worker, "2", 'echo mine > "$TMPDIR/a.txt"'],
			[g, "3", 'cat "$TMPDIR/a.txt"'],
		] as const) {
			await at.decide(id, "bash", { command });
			expect(await at.run(id, "bash", { command })).toBe(
				id === "3" ? "mine\n" : "(no output)",
			);
		}
	});

	test("does not follow a link that was put in its way", async () => {
		const g = gate();
		mkdirSync(join(g.project, "notes"));
		writeFileSync(join(g.project, "notes/secret.txt"), "MINE");
		const input = { path: "notes/secret.txt", content: "CHANGED" };
		expect(await g.decide("1", "write", input)).toBeUndefined();
		expect(await g.decide("2", "read", input)).toBeUndefined();
		expect(await g.decide("3", "ls", { path: "notes" })).toBeUndefined();
		expect(await g.decide("4", "grep", { path: "notes", pattern: "x" })).toBe(
			undefined,
		);
		renameSync(join(g.project, "notes"), join(g.project, "moved"));
		symlinkSync(g.outside, join(g.project, "notes"));
		await expect(g.run("1", "write", input)).rejects.toThrow("changed before");
		await expect(g.run("2", "read", input)).rejects.toThrow("changed before");
		await expect(g.run("3", "ls", { path: "notes" })).rejects.toThrow(
			"changed",
		);
		await expect(
			g.run("4", "grep", { path: "notes", pattern: "x" }),
		).rejects.toThrow("changed");
		expect(readFileSync(join(g.outside, "secret.txt"), "utf8")).toBe(
			"OUTSIDE TEXT",
		);
	});

	test("makes nothing outside while a folder and a link to outside keep changing places", async () => {
		const g = gate();
		mkdirSync(join(g.project, "notes"));
		symlinkSync(g.outside, join(g.project, "way-out"));
		const swap = Bun.spawn(
			[
				process.execPath,
				"-e",
				// both names always exist: the two change places in one step
				`const { dlopen } = require("bun:ffi"); const name = (text) => Buffer.from(text + "\\0");
				const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", { renamex_np: { args: ["ptr", "ptr", "u32"], returns: "i32" } });
				const [one, two] = [name("notes"), name("way-out")];
				for (const end = Date.now() + 2500; Date.now() < end; )
					if (symbols.renamex_np(one, two, 2) !== 0) process.exit(1);`,
			],
			{ cwd: g.project, stdout: "ignore", stderr: "inherit" },
		);
		const before = readdirSync(g.outside);
		let written = 0;
		for (let i = 0; swap.exitCode === null; i++) {
			for (const [id, tool, input] of [
				[`w${i}`, "write", { path: `notes/${i}.txt`, content: "x" }],
				[`d${i}`, "write", { path: `notes/d${i}/e/f.txt`, content: "x" }],
				[`l${i}`, "ls", { path: "notes" }],
			] as const) {
				// asked or refused while the link is in place: nothing answers, so only what runs without a question
				const reply = g.decide(id, tool, input);
				if ((await Promise.race([reply, Bun.sleep(5)])) !== undefined) continue;
				const waiting = g.permissions.requests.pending("video");
				if (waiting) {
					g.permissions.requests.answer("video", waiting.id, "decline");
					await reply;
					continue;
				}
				const text = await g.run(id, tool, input).catch(() => undefined);
				if (tool === "write" && text) written++;
				if (tool === "ls") expect(text ?? "").not.toContain("secret.txt");
			}
			await Bun.sleep(0);
		}
		expect(await swap.exited).toBe(0);
		expect(readdirSync(g.outside)).toEqual(before);
		expect(written).toBeGreaterThan(0);
	});

	test("does not write a file that got another name, or the daemon's", async () => {
		const g = gate();
		const input = { path: "new.txt", content: "CHANGED" };
		await g.decide("1", "write", input);
		linkSync(join(g.outside, "secret.txt"), join(g.project, "new.txt"));
		await expect(g.run("1", "write", input)).rejects.toThrow("changed before");
		rmSync(join(g.project, "new.txt"));
		await g.decide("2", "write", input);
		linkSync(join(g.project, "document.json"), join(g.project, "new.txt"));
		await expect(g.run("2", "write", input)).rejects.toThrow("command_propose");
		expect(readFileSync(join(g.outside, "secret.txt"), "utf8")).toBe(
			"OUTSIDE TEXT",
		);
	});

	test("in YOLO is decided again when the person went back to the default mode", async () => {
		const g = gate();
		g.permissions.modes.set(g.key, "yolo");
		const input = { path: "../outside/secret.txt" };
		expect(await g.decide("1", "read", input)).toBeUndefined();
		expect(await g.decide("2", "read", input)).toBeUndefined();
		expect(await g.run("1", "read", input)).toContain("OUTSIDE TEXT");
		g.permissions.modes.set(g.key, "default");
		await expect(g.run("2", "read", input)).rejects.toThrow("changed before");
	});

	test("writes over, reads long files in part and reads an image", async () => {
		const g = gate();
		const write = { path: "script.txt", content: "short" };
		await g.decide("1", "write", write);
		await g.run("1", "write", write);
		expect(readFileSync(join(g.project, "script.txt"), "utf8")).toBe("short");
		writeFileSync(
			join(g.project, "long.txt"),
			Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join("\n"),
		);
		const read = { path: "long.txt", offset: 4000, limit: 2 };
		await g.decide("2", "read", read);
		expect(await g.run("2", "read", read)).toStartWith("line 4000\nline 4001");
		await g.decide("3", "read", { path: "none.txt" });
		await expect(g.run("3", "read", { path: "none.txt" })).rejects.toThrow(
			"ENOENT",
		);
		writeFileSync(
			join(g.project, "dot.png"),
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
				"base64",
			),
		);
		await g.decide("4", "read", { path: "dot.png" });
		expect(await g.run("4", "read", { path: "dot.png" })).toContain(
			"Read image file [image/png]",
		);
	});

	test("refuses bash_background if cwd becomes a symlink or mode changes back from YOLO", async () => {
		const g = gate();
		mkdirSync(join(g.project, "work"));
		const linkSwap = { command: "echo hi > ran.txt", cwd: "work" };
		expect(await g.decide("bg1", "bash_background", linkSwap)).toBeUndefined();
		renameSync(join(g.project, "work"), join(g.project, "work-old"));
		symlinkSync(g.outside, join(g.project, "work"));
		const swapped = JSON.parse(
			(await g.run("bg1", "bash_background", linkSwap)) ?? "{}",
		) as { ok?: boolean; message?: string };
		expect(swapped.ok).toBe(false);
		expect(swapped.message).toContain("changed before");
		expect(existsSync(join(g.outside, "ran.txt"))).toBe(false);

		g.permissions.modes.set(g.key, "yolo");
		const yoloOutside = {
			command: "echo hi > ../outside/yolo-after-default.txt",
			outside_sandbox: true,
		};
		expect(
			await g.decide("bg2", "bash_background", yoloOutside),
		).toBeUndefined();
		g.permissions.modes.set(g.key, "default");
		const afterDefault = JSON.parse(
			(await g.run("bg2", "bash_background", yoloOutside)) ?? "{}",
		) as { ok?: boolean; message?: string };
		expect(afterDefault.ok).toBe(false);
		expect(afterDefault.message).toContain("changed before");
		expect(existsSync(join(g.outside, "yolo-after-default.txt"))).toBe(false);
	});
});

test("every tool Fishcut gives a session on this computer has a rule of its own", () => {
	const at = folders();
	const project = Project.open(
		join(at.root, "made"),
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "Tools", managed: true },
	);
	const bg = new BackgroundShellManager(join(at.root, "bg-logs"));
	cleanups.push(async () => {
		await bg.dispose();
		project.close();
	});
	const tools = [
		...fishcutPiTools(
			project,
			() => true,
			join(at.root, "d.sock"),
			undefined,
			at.data,
			true,
			async () => "ok",
			undefined,
			undefined,
			undefined,
			{
				backgroundShells: bg,
				runSubagent: async () => ({
					role: "worker",
					mode: "readonly",
					model: "fake/model",
					thinking_level: "medium",
					turns: 1,
					tool_calls: 0,
					summary: "ok",
				}),
			},
		),
		...workspacePiTools(at.data, [makeProjectCreateTool(() => "id")]),
		// only an 분석 프로젝트 has it, whose session has no gate today (#2542)
		templateProposeTool(
			project,
			at.data,
			() => true,
			async () => {},
		),
	];
	expect(tools.length).toBeGreaterThan(13);
	const scope = permissionScope({
		project: at.project,
		cwd: at.project,
		dataDir: at.data,
		skillDirs: [],
	});
	// A tool that is missing here must be added to `FISHCUT_TOOLS` in agent-permission.ts after deciding that it may
	// run without a question, or it asks the person every time.
	expect(
		tools
			.map(({ name }) => name)
			.filter(
				(tool) =>
					decide(
						{
							tool,
							input: tool === "bash_background" ? { command: "true" } : {},
						},
						"default",
						scope,
						{ sandbox: true },
					).action !== "run",
			),
	).toEqual([]);
});
