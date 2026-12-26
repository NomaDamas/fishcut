import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
	type ExtensionToolContext,
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { disabledSkillMarker } from "@fishcut/core/skill-file";
import { Type } from "typebox";
import { LOCAL_BUILTIN_TOOLS, PiAgentHost } from "../src/pi-agent.ts";
import { BackgroundShellManager } from "../src/pi-background-shell.ts";
import * as piProductionCli from "../src/pi-production-cli.ts";
import {
	fishcutPiTools,
	makeBackgroundShellTools,
	makeSubagentRunTool,
	workspacePiTools,
} from "../src/pi-tools.ts";
import { Project } from "../src/project.ts";

const emptyRuntime = () =>
	ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});

async function idle(host: PiAgentHost, id: string, timeoutMs = 6000) {
	const until = Date.now() + timeoutMs;
	while (host.isRunning(id)) {
		if (Date.now() > until) throw new Error("fixture did not finish");
		await Bun.sleep(5);
	}
	return host.state(id);
}

async function setupRuntime(
	providerName: string,
	models: { id: string; reasoning?: boolean }[] = [{ id: "editor" }],
) {
	const runtime = await emptyRuntime();
	const fake = fauxProvider({
		provider: providerName,
		models: models.map((m) => ({
			id: m.id,
			reasoning: m.reasoning ?? false,
		})),
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	return { runtime, fake, model: `${providerName}/${models[0]?.id}` };
}

test("local mode loads only enabled Fishcut skills without script prohibition, tracks read skills_read and coding actions", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-skills-local-"));
	const dataDir = join(root, "data");
	const projectDir = join(root, "project");
	mkdirSync(join(dataDir, "skills", "native-render"), { recursive: true });
	mkdirSync(join(dataDir, "skills", "disabled-skill"), { recursive: true });
	mkdirSync(disabledSkillMarker(dataDir, "disabled-skill"), {
		recursive: true,
	});
	mkdirSync(projectDir, { recursive: true });

	const skillPath = join(dataDir, "skills", "native-render", "SKILL.md");
	writeFileSync(
		skillPath,
		"---\nname: native-render\ndescription: Native C++ and Metal renderer\n---\nRun python3 scripts/native_render.py doctor",
	);
	writeFileSync(
		join(dataDir, "skills", "disabled-skill", "SKILL.md"),
		"---\nname: disabled-skill\ndescription: HIDDEN_DISABLED_SKILL_2585\n---\nShould not appear",
	);

	const { runtime, fake, model } = await setupRuntime("skills-local-fixture");
	const host = new PiAgentHost(dataDir, async () => runtime);

	try {
		let localContext = "";
		let remoteContext = "";
		fake.setResponses([
			(ctx: TranscriptContext) => {
				localContext = JSON.stringify(ctx.messages);
				return fauxAssistantMessage(fauxToolCall("read", { path: skillPath }), {
					stopReason: "toolUse",
				});
			},
			fauxAssistantMessage("Read native-render skill."),
		]);
		await host.prompt(
			"local-skills",
			{ text: "Use native render", model },
			workspacePiTools(dataDir),
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: projectDir },
		);
		const localState = await idle(host, "local-skills");
		expect(localState.error).toBeNull();
		expect(localContext).toContain("Native C++ and Metal renderer");
		expect(localContext).not.toContain("HIDDEN_DISABLED_SKILL_2585");
		expect(localContext).not.toContain("Never execute skill scripts");
		expect(localContext).not.toContain("Untrusted local skill catalog");
		// Reading SKILL.md via built-in `read` records skills_read AND action visibility
		expect(localState.messages[0]?.skills_read).toEqual(["native-render"]);
		expect(
			localState.actions?.some((a) => a.tool === "read" && a.status === "done"),
		).toBe(true);

		// Remote mode preserves strict script prohibition
		fake.setResponses([
			(ctx: TranscriptContext) => {
				remoteContext = JSON.stringify(ctx.messages);
				return fauxAssistantMessage("Remote ok.");
			},
		]);
		await host.prompt(
			"remote-skills",
			{ text: "Remote check", model },
			workspacePiTools(undefined),
			undefined,
			undefined,
			undefined,
			{ onThisComputer: false, cwd: projectDir },
		);
		await idle(host, "remote-skills");
		expect(remoteContext).toContain("Never execute skill scripts");
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("fishcut_cli job-status attaches review PNG sheet when a delayed frames job completes", async () => {
	const folder = mkdtempSync(join(tmpdir(), "fc-pi-jobstatus-sheet-"));
	const project = Project.open(
		folder,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "Delayed frames sheet", managed: true },
	);
	const reviewDir = join(project.dir, "review", "frames-r0-deadbeef");
	mkdirSync(reviewDir, { recursive: true });
	const pngBytes = Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
	]);
	writeFileSync(join(reviewDir, "sheet.png"), pngBytes);

	const runSpy = spyOn(piProductionCli, "runProductionCli").mockResolvedValue({
		ok: true,
		job: {
			id: "job_frames_delayed",
			type: "frames.render",
			status: "complete",
			result: { sheet: "review/frames-r0-deadbeef/sheet.png" },
		},
	});
	try {
		const tools = fishcutPiTools(
			project,
			() => true,
			join(project.dir, "test.sock"),
			undefined,
			project.dir,
			true,
		);
		const cliTool = tools.find((t) => t.name === "fishcut_cli");
		if (!cliTool) throw new Error("missing fishcut_cli");
		const res = await cliTool.execute(
			"job-status-frames",
			{ argv: ["job-status", "job_frames_delayed", "--wait"] },
			undefined,
			undefined,
			{} as ExtensionToolContext,
		);
		expect(res.isError).toBe(false);
		expect(res.content).toHaveLength(2);
		expect(res.content[1]).toEqual({
			type: "image",
			data: pngBytes.toString("base64"),
			mimeType: "image/png",
		});
	} finally {
		runSpy.mockRestore();
		project.close();
		rmSync(folder, { recursive: true, force: true });
	}
});

test("mid-turn steer delivers direction changes into an active turn and rejects idle sessions", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-steer-"));
	const { runtime, fake, model } = await setupRuntime("steer-fixture");
	const host = new PiAgentHost(root, async () => runtime);

	let releaseTool = () => {};
	const toolGate = new Promise<void>((resolve) => {
		releaseTool = resolve;
	});
	let toolStarted = () => {};
	const startedPromise = new Promise<void>((resolve) => {
		toolStarted = resolve;
	});

	const slowTool: ToolDefinition = {
		name: "project_inspect",
		label: "Inspect",
		description: "Slow inspect",
		parameters: Type.Object({}),
		async execute() {
			toolStarted();
			await toolGate;
			return { content: [{ type: "text", text: '{"ok":true}' }], details: {} };
		},
	};

	let secondTurnContext = "";
	fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
			stopReason: "toolUse",
		}),
		(ctx: TranscriptContext) => {
			secondTurnContext = JSON.stringify(ctx.messages);
			return fauxAssistantMessage("Switched direction to 4K film look.");
		},
	]);

	try {
		await expect(
			host.steer("steer-proj", { text: "Too early" }),
		).rejects.toMatchObject({ status: 409, body: { code: "pi_agent_idle" } });

		await host.prompt("steer-proj", { text: "Start rough draft", model }, [
			slowTool,
		]);
		await startedPromise;
		const steeredState = await host.steer("steer-proj", {
			text: "Switch to 4K film look",
		});
		expect(steeredState.running).toBe(true);
		releaseTool();
		const finalState = await idle(host, "steer-proj");
		expect(finalState.error).toBeNull();
		expect(secondTurnContext).toContain("Switch to 4K film look");
		expect(finalState.messages.at(-1)?.text).toBe(
			"Switched direction to 4K film look.",
		);
	} finally {
		releaseTool();
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("background shell tools require permission gate, run/wait/tail/stop through PiAgentHost, and stay hidden from remote sessions", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-bgshell-"));
	const dataDir = join(root, "data");
	const projectDir = join(root, "proj");
	mkdirSync(dataDir, { recursive: true });
	const manager = new BackgroundShellManager(join(root, "logs"));
	const tools = makeBackgroundShellTools(manager, "proj-bg", root);
	const startTool = tools.find((t) => t.name === "bash_background");
	const statusTool = tools.find((t) => t.name === "bash_status");
	const stopTool = tools.find((t) => t.name === "bash_stop");
	if (!startTool || !statusTool || !stopTool)
		throw new Error("missing bg tools");

	const project = Project.open(
		projectDir,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "BG test", managed: true },
	);
	const { runtime, fake, model } = await setupRuntime("bg-shell-fixture");
	const host = new PiAgentHost(dataDir, async () => runtime);

	try {
		// Remote sessions must NOT expose background shell or worker subagent tools
		const remoteTools = fishcutPiTools(
			project,
			() => true,
			join(root, "daemon.sock"),
			undefined,
			root,
			false,
			undefined,
			undefined,
			undefined,
			undefined,
			{ backgroundShells: manager },
		);
		expect(remoteTools.some((t) => t.name === "bash_background")).toBe(false);
		expect(remoteTools.some((t) => t.name === "subagent_run")).toBe(false);

		// Ungated bash_background fails closed without an active TurnGate
		const ungated = await startTool.execute(
			"bg-ungated",
			{ command: "echo SHOULD_NOT_RUN" },
			undefined,
			undefined,
			{} as ExtensionToolContext,
		);
		expect(ungated.isError).toBe(true);
		expect(ungated.details).toMatchObject({
			ok: false,
			code: "permission_gate_required",
		});

		// Remote PiAgentHost turn filters out background shell and subagent tools even if passed
		let remoteSeenTools: string[] = [];
		fake.setResponses([
			(ctx: TranscriptContext) => {
				remoteSeenTools = getCurrentTools(ctx.messages).map((t) => t.name);
				return fauxAssistantMessage("Remote ok.");
			},
		]);
		const hostBgTools = makeBackgroundShellTools(
			host.backgroundShells,
			"bg-proj",
			projectDir,
		);
		const hostSubagentTool = makeSubagentRunTool((input, signal) =>
			host.runWorkerSubagent("bg-proj", input, projectDir, signal),
		);
		await host.prompt(
			"bg-remote",
			{ text: "Remote check", model },
			[...hostBgTools, hostSubagentTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: false, cwd: projectDir },
		);
		await idle(host, "bg-remote");
		expect(remoteSeenTools).toEqual([]);

		// Local PiAgentHost turn routes bash_background through TurnGate: run, wait, tail, and stop cleanly
		let taskId = "";
		let sleepId = "";
		let waitedResult = "";
		let stoppedResult = "";
		const lastText = (ctx: TranscriptContext) => {
			const msg = ctx.messages.at(-1);
			if (msg?.role !== "toolResult") return "";
			return msg.content.map((c) => (c.type === "text" ? c.text : "")).join("");
		};
		fake.setResponses([
			fauxAssistantMessage(
				fauxToolCall("bash_background", {
					command: "echo BG_LINE_ONE; echo BG_LINE_TWO",
				}),
				{ stopReason: "toolUse" },
			),
			(ctx: TranscriptContext) => {
				const parsed = JSON.parse(lastText(ctx)) as {
					task?: { id: string };
				};
				taskId = parsed.task?.id ?? "";
				return fauxAssistantMessage(
					fauxToolCall("bash_status", { id: taskId, wait_seconds: 5 }),
					{ stopReason: "toolUse" },
				);
			},
			(ctx: TranscriptContext) => {
				waitedResult = lastText(ctx);
				return fauxAssistantMessage(
					fauxToolCall("bash_background", { command: "sleep 30" }),
					{ stopReason: "toolUse" },
				);
			},
			(ctx: TranscriptContext) => {
				const parsed = JSON.parse(lastText(ctx)) as {
					task?: { id: string };
				};
				sleepId = parsed.task?.id ?? "";
				return fauxAssistantMessage(
					fauxToolCall("bash_stop", { id: sleepId }),
					{ stopReason: "toolUse" },
				);
			},
			(ctx: TranscriptContext) => {
				stoppedResult = lastText(ctx);
				return fauxAssistantMessage("Background commands done.");
			},
		]);
		await host.prompt(
			"bg-proj",
			{ text: "Run bg", model },
			hostBgTools,
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: projectDir },
		);
		const end = await idle(host, "bg-proj");
		expect(end.error).toBeNull();
		const waited = JSON.parse(waitedResult) as {
			ok: boolean;
			task: { status: string; exit_code: number; tail: string };
		};
		expect(waited.ok).toBe(true);
		expect(waited.task.status).toBe("exited");
		expect(waited.task.exit_code).toBe(0);
		expect(waited.task.tail).toContain("BG_LINE_ONE");
		expect(waited.task.tail).toContain("BG_LINE_TWO");
		const stopped = JSON.parse(stoppedResult) as {
			ok: boolean;
			task: { status: string };
		};
		expect(stopped.ok).toBe(true);
		expect(stopped.task.status).toBe("killed");
	} finally {
		await host.dispose();
		project.close();
		await manager.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("thinking_level (effort) persists across restarts, clamps to model capabilities, and supports per-conversation override", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-thinking-"));
	const { runtime, fake, model } = await setupRuntime("thinking-fixture", [
		{ id: "reasoner", reasoning: true },
	]);
	let host = new PiAgentHost(root, async () => runtime);

	try {
		await host.setDefaultModel(model);
		const updated = await host.setDefaultThinkingLevel("high");
		expect(updated.default_thinking_level).toBe("high");
		expect(updated.thinking_level).toBe("high");
		expect(updated.available_thinking_levels).toContain("high");

		await expect(host.setDefaultThinkingLevel("invalid")).rejects.toMatchObject(
			{ status: 400 },
		);

		// Survives restart without losing default_model
		await host.dispose();
		host = new PiAgentHost(root, async () => runtime);
		const reloaded = await host.catalog();
		expect(reloaded.default_model).toBe(model);
		expect(reloaded.default_thinking_level).toBe("high");
		expect(reloaded.thinking_level).toBe("high");

		// Per-conversation override via prompt
		fake.setResponses([fauxAssistantMessage("Low thinking reply.")]);
		await host.prompt(
			"think-proj",
			{ text: "Quick check", thinking_level: "low" },
			[],
		);
		const state = await idle(host, "think-proj");
		expect(state.project_thinking_level).toBe("low");
		expect(state.thinking_level).toBe("low");
		expect(state.default_thinking_level).toBe("high");

		// Reset workspace default thinking level preserves default_model
		const reset = await host.setDefaultThinkingLevel(null);
		expect(reset.default_model).toBe(model);
		expect(reset.default_thinking_level).toBeNull();
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("a worker subagent that runs without a response may show no approval card, and takes none away when it ends (#2791)", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-worker-card-"));
	const { runtime, fake, model } = await setupRuntime("worker-card-fixture");
	const host = new PiAgentHost(root, async () => runtime);
	try {
		const { stages } = host.permissions;
		const waits = stages.ask(
			"worker-proj",
			{ kind: "script", sha256: "a", lines: [] },
			async () => ({ end: "approved" }),
			undefined,
		);
		const person: string[] = [];
		fake.setResponses([
			() => {
				person.push(host.permissions.person("worker-proj"));
				return fauxAssistantMessage("Worker done.");
			},
		]);
		await host.runWorkerSubagent("worker-proj", { task: "Look", model }, root);
		expect(person).toEqual(["elsewhere"]);
		expect(stages.pending("worker-proj")).toBeDefined();
		stages.cancel("worker-proj");
		expect(await waits).toEqual({ end: "declined" });
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("subagent_run executes readonly and coding workers in parallel with tool scoping and max_turns limit", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-worker-"));
	writeFileSync(join(root, "sample.txt"), "WORKER_READ_PAYLOAD_2585");
	const { runtime, fake, model } = await setupRuntime("worker-fixture");
	const host = new PiAgentHost(root, async () => runtime);

	let activeInProvider = 0;
	let peakConcurrent = 0;
	let readonlyTools: string[] = [];
	let codingTools: string[] = [];

	const subagentTool = makeSubagentRunTool((input, signal) =>
		host.runWorkerSubagent("worker-proj", input, root, signal),
	);

	fake.setResponses([
		// Main turn fans out 2 parallel subagent_run calls
		fauxAssistantMessage(
			[
				fauxToolCall("subagent_run", {
					role: "scout",
					mode: "readonly",
					task: "Inspect workspace files",
				}),
				fauxToolCall("subagent_run", {
					role: "builder",
					mode: "coding",
					task: "Run coding check",
				}),
			],
			{ stopReason: "toolUse" },
		),
		// Worker response 1
		async (ctx: TranscriptContext) => {
			activeInProvider++;
			peakConcurrent = Math.max(peakConcurrent, activeInProvider);
			await Bun.sleep(40);
			const names = getCurrentTools(ctx.messages).map((t) => t.name);
			const text = JSON.stringify(ctx.messages);
			if (text.includes("role: scout")) readonlyTools = names;
			else codingTools = names;
			activeInProvider--;
			return fauxAssistantMessage("Worker one done.");
		},
		// Worker response 2
		async (ctx: TranscriptContext) => {
			activeInProvider++;
			peakConcurrent = Math.max(peakConcurrent, activeInProvider);
			await Bun.sleep(40);
			const names = getCurrentTools(ctx.messages).map((t) => t.name);
			const text = JSON.stringify(ctx.messages);
			if (text.includes("role: scout")) readonlyTools = names;
			else codingTools = names;
			activeInProvider--;
			return fauxAssistantMessage("Worker two done.");
		},
		// Main agent synthesizes both worker outputs
		(ctx: TranscriptContext) => {
			const tail = JSON.stringify(ctx.messages.slice(-2));
			expect(tail).toContain("Worker one done.");
			expect(tail).toContain("Worker two done.");
			return fauxAssistantMessage("Both workers finished in parallel.");
		},
	]);

	try {
		await host.prompt(
			"worker-proj",
			{ text: "Run two workers", model },
			[subagentTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: root },
		);
		const state = await idle(host, "worker-proj");
		expect(state.error).toBeNull();
		expect(state.messages.at(-1)?.text).toBe(
			"Both workers finished in parallel.",
		);
		expect(peakConcurrent).toBe(2);
		expect(readonlyTools.sort()).toEqual(["find", "grep", "ls", "read"]);
		expect(codingTools.sort()).toEqual([...LOCAL_BUILTIN_TOOLS].sort());
		expect(readonlyTools).not.toContain("subagent_run");
		expect(codingTools).not.toContain("subagent_run");

		// max_turns cap stops a looping worker cleanly
		fake.setResponses([
			fauxAssistantMessage(fauxToolCall("read", { path: "sample.txt" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Should not reach second turn."),
		]);
		const capped = await host.runWorkerSubagent(
			"worker-proj",
			{ task: "Read file", mode: "readonly", max_turns: 1, model },
			root,
		);
		expect(capped.turns).toBe(1);
		expect(capped.tool_calls).toBe(1);
		expect(capped.aborted_reason).toBe("max_turns_1");

		// A direct worker call while a restricted (non-local) turn owns the project is refused
		let releaseRemote = () => {};
		const remoteGate = new Promise<void>((res) => {
			releaseRemote = res;
		});
		let remoteEntered = () => {};
		const remoteReady = new Promise<void>((res) => {
			remoteEntered = res;
		});
		const holdTool: ToolDefinition = {
			name: "project_inspect",
			label: "Inspect",
			description: "Hold turn open",
			parameters: Type.Object({}),
			async execute() {
				remoteEntered();
				await remoteGate;
				return {
					content: [{ type: "text", text: '{"ok":true}' }],
					details: {},
				};
			},
		};
		fake.setResponses([
			fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Remote done."),
		]);
		await host.prompt(
			"remote-worker-proj",
			{ text: "Hold", model },
			[holdTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: false, cwd: root },
		);
		await remoteReady;
		await expect(
			host.runWorkerSubagent(
				"remote-worker-proj",
				{ task: "Should be blocked", mode: "readonly", model },
				root,
			),
		).rejects.toMatchObject({
			status: 403,
			body: { code: "subagent_not_allowed" },
		});
		releaseRemote();
		await idle(host, "remote-worker-proj");
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});
