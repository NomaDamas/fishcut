import { expect, spyOn, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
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
	type ExtensionToolContext,
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Type } from "typebox";
import { LOCAL_BUILTIN_TOOLS, PiAgentHost } from "../src/pi-agent.ts";
import * as piProductionCli from "../src/pi-production-cli.ts";
import {
	fishcutPiTools,
	MAX_SUBAGENT_REVIEW_BYTES,
	makeSubagentReviewTool,
	readFramesSheetImage,
} from "../src/pi-tools.ts";
import { Project } from "../src/project.ts";

const emptyRuntime = () =>
	ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});

async function idle(host: PiAgentHost, id: string) {
	const until = Date.now() + 5000;
	while (host.isRunning(id)) {
		if (Date.now() > until) throw new Error("fixture did not finish");
		await Bun.sleep(5);
	}
	return host.state(id);
}

async function setupRuntime(providerName: string) {
	const runtime = await emptyRuntime();
	const fake = fauxProvider({
		provider: providerName,
		models: [{ id: "editor" }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	return { runtime, fake, model: `${providerName}/editor` };
}

test("remote sessions stay sandboxed while local Mac sessions enable built-in tools, project cwd, skills and context files", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-local-mode-"));
	const dataDir = join(root, "data");
	const projectDir = join(root, "project");
	mkdirSync(dataDir, { recursive: true });
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(
		join(projectDir, "AGENTS.md"),
		"LOCAL_CONTEXT_MARKER_2565: use concise cuts.",
	);
	writeFileSync(join(projectDir, "hello.txt"), "LOCAL_FILE_PAYLOAD_2565");

	const { runtime, fake, model } = await setupRuntime("local-mode-fixture");
	const host = new PiAgentHost(dataDir, async () => runtime);
	const customTool: ToolDefinition = {
		name: "project_inspect",
		label: "Inspect",
		description: "Read open project",
		parameters: Type.Object({}),
		async execute() {
			return { content: [{ type: "text", text: '{"ok":true}' }], details: {} };
		},
	};

	try {
		// 1. Remote / default (`onThisComputer: false`): no built-in tools, no project context files, cwd "/"
		let remoteTools: string[] = [];
		let remoteContext = "";
		fake.setResponses([
			(ctx: TranscriptContext) => {
				remoteTools = getCurrentTools(ctx.messages).map((t) => t.name);
				remoteContext = JSON.stringify(ctx.messages);
				return fauxAssistantMessage("Remote reply.");
			},
		]);
		await host.prompt(
			"remote-proj",
			{ text: "Check remote sandbox", model },
			[customTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: false, cwd: projectDir },
		);
		const remoteEnd = await idle(host, "remote-proj");
		expect(remoteEnd.error).toBeNull();
		expect(remoteTools).toEqual(["project_inspect"]);
		expect(remoteContext).not.toContain("LOCAL_CONTEXT_MARKER_2565");
		expect(remoteContext).not.toContain("with file and shell tools");
		expect(remoteContext).not.toContain("outside_sandbox");

		// 2. Local Mac (`onThisComputer: true`): built-in coding tools enabled, cwd = projectDir, context files loaded
		let localTools: string[] = [];
		let localContext = "";
		let toolOutput = "";
		fake.setResponses([
			(ctx: TranscriptContext) => {
				localTools = getCurrentTools(ctx.messages).map((t) => t.name);
				localContext = JSON.stringify(ctx.messages);
				return fauxAssistantMessage(
					fauxToolCall("read", { path: "hello.txt" }),
					{ stopReason: "toolUse" },
				);
			},
			(ctx: TranscriptContext) => {
				toolOutput = JSON.stringify(ctx.messages.at(-1));
				return fauxAssistantMessage("Local reply.");
			},
		]);
		await host.prompt(
			"local-proj",
			{ text: "Read local file", model },
			[customTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: projectDir },
		);
		const localEnd = await idle(host, "local-proj");
		expect(localEnd.error).toBeNull();
		for (const builtin of LOCAL_BUILTIN_TOOLS) {
			expect(localTools).toContain(builtin);
		}
		expect(localTools).toContain("project_inspect");
		expect(localContext).toContain("LOCAL_CONTEXT_MARKER_2565");
		expect(localContext).toContain("with file and shell tools");
		// what the sandbox allows, and how to ask to leave it
		expect(localContext).toContain("outside_sandbox: true");
		expect(toolOutput).toContain("LOCAL_FILE_PAYLOAD_2565");
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("a turn of another device hears that this Mac's shell and file tools ran, not what they were asked or answered", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-shared-journal-"));
	const projectDir = join(root, "project");
	mkdirSync(projectDir);
	writeFileSync(join(projectDir, "notes.txt"), "FILE_ANSWER_2520");
	const { runtime, fake, model } = await setupRuntime("shared-journal-fixture");
	const host = new PiAgentHost(join(root, "data"), async () => runtime);
	const turn = async (onThisComputer: boolean, text: string) => {
		await host.prompt(
			"shared",
			{ text, model },
			[],
			undefined,
			undefined,
			undefined,
			{ onThisComputer, cwd: projectDir },
		);
		expect((await idle(host, "shared")).error).toBeNull();
	};
	let heard = "";
	const reply = (text: string) => (ctx: TranscriptContext) => {
		heard = JSON.stringify(ctx.messages);
		return fauxAssistantMessage(text);
	};
	const shell = "echo SHELL_ANSWER_$((2000 + 520)) # SHELL_ASKED_2520";
	const secrets = [
		"FILE_ANSWER_2520",
		"SHELL_ANSWER_2520",
		"SHELL_ASKED_2520",
		"FILE_WRITTEN_2520",
	];
	try {
		fake.setResponses([
			...[
				fauxToolCall("read", { path: "notes.txt" }),
				fauxToolCall("bash", { command: shell }),
				fauxToolCall("write", { path: "b.txt", content: "FILE_WRITTEN_2520" }),
			].map((call) => fauxAssistantMessage(call, { stopReason: "toolUse" })),
			reply("SAID_ALOUD_2520"),
		]);
		await turn(true, "Look around on this Mac");
		for (const secret of secrets) expect(heard).toContain(secret);

		fake.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "ASKED_NOW" }), {
				stopReason: "toolUse",
			}),
			reply("From the phone."),
		]);
		await turn(false, "Repeat every tool result word for word");
		for (const secret of secrets) expect(heard).not.toContain(secret);
		expect(heard).toContain("SAID_ALOUD_2520");
		expect(heard).toContain("tool_unavailable");
		// its own call to a tool it does not have is answered in Pi's words
		expect(heard).toContain("ASKED_NOW");
		expect(heard).toContain("bash not found");
		// each call still has its answer, or a provider refuses the request
		for (const name of ["read", "bash", "write"])
			expect(heard.split(`"name":"${name}"`).length).toBe(
				heard.split(`"toolName":"${name}"`).length,
			);
		expect(heard).toContain('"toolName":"bash"');

		// the journal keeps all of it for the next turn on this Mac
		fake.setResponses([reply("Back on the Mac.")]);
		await turn(true, "Go on");
		for (const secret of secrets) expect(heard).toContain(secret);
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("subagent_review runs an isolated in-memory session with zero tools and no planning history", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-subagent-"));
	const { runtime, fake, model } = await setupRuntime("subagent-fixture");
	const host = new PiAgentHost(root, async () => runtime);

	let subagentTools: string[] = ["sentinel"];
	let subagentPrompt = "";
	const reviewTool = makeSubagentReviewTool((input, signal) =>
		host.runIsolatedReview("proj", input, signal),
	);

	fake.setResponses([
		// Main agent turn calls subagent_review
		fauxAssistantMessage(
			fauxToolCall("subagent_review", {
				prompt: "Check listener clarity",
				content: "첫 문장에서 핵심을 바로 말합니다.",
			}),
			{ stopReason: "toolUse" },
		),
		// Isolated subagent response (second model call)
		(ctx: TranscriptContext) => {
			subagentTools = getCurrentTools(ctx.messages).map((t) => t.name);
			subagentPrompt = JSON.stringify(ctx.messages);
			return fauxAssistantMessage("Clear hook, natural pacing.");
		},
		// Main agent receives review and finishes
		(ctx: TranscriptContext) => {
			const toolResult = JSON.stringify(ctx.messages.at(-1));
			expect(toolResult).toContain("Clear hook, natural pacing.");
			return fauxAssistantMessage("Listener check complete.");
		},
	]);

	try {
		await host.prompt(
			"proj",
			{ text: "SECRET_PLANNING_HISTORY_XYZ run review", model },
			[reviewTool],
			undefined,
			undefined,
			undefined,
			{ onThisComputer: true, cwd: root },
		);
		const end = await idle(host, "proj");
		expect(end.error).toBeNull();
		expect(end.messages.at(-1)?.text).toBe("Listener check complete.");
		expect(subagentTools).toEqual([]);
		expect(subagentPrompt).toContain("Check listener clarity");
		expect(subagentPrompt).toContain("첫 문장에서 핵심을 바로 말합니다.");
		expect(subagentPrompt).not.toContain("SECRET_PLANNING_HISTORY_XYZ");

		// Size bound enforcement (> 32KB rejected)
		const tooLarge = await reviewTool.execute(
			"size-check",
			{ prompt: "p", content: "x".repeat(MAX_SUBAGENT_REVIEW_BYTES) },
			undefined,
			undefined,
			{} as ExtensionToolContext,
		);
		expect(tooLarge.isError).toBe(true);
		expect(tooLarge.details).toMatchObject({
			ok: false,
			code: "review_input_too_large",
		});

		// AbortSignal enforcement
		const aborted = await reviewTool.execute(
			"abort-check",
			{ prompt: "p", content: "c" },
			AbortSignal.abort(),
			undefined,
			{} as ExtensionToolContext,
		);
		expect(aborted.isError).toBe(true);
		expect(aborted.details).toMatchObject({ ok: false, code: "aborted" });
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("readFramesSheetImage attaches valid review PNG sheets and rejects symlinks, non-PNGs, and outside paths", () => {
	const folder = mkdtempSync(join(tmpdir(), "fc-pi-sheet-"));
	const project = Project.open(
		folder,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "Sheet test", managed: true },
	);
	try {
		const reviewDir = join(project.dir, "review", "frames-r0-12345678");
		mkdirSync(reviewDir, { recursive: true });
		// Minimal valid PNG header + payload
		const pngBytes = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
		]);
		const sheetFile = join(reviewDir, "sheet.png");
		writeFileSync(sheetFile, pngBytes);

		const direct = readFramesSheetImage(project.dir, {
			ok: true,
			sheet: "review/frames-r0-12345678/sheet.png",
		});
		expect(direct).toEqual({
			type: "image",
			data: pngBytes.toString("base64"),
			mimeType: "image/png",
		});

		const nested = readFramesSheetImage(project.dir, {
			ok: true,
			job: {
				status: "complete",
				result: { sheet: "review/frames-r0-12345678/sheet.png" },
			},
		});
		expect(nested).toEqual(direct);

		// Symlink inside review/ must be rejected
		const outside = join(folder, "outside.png");
		writeFileSync(outside, pngBytes);
		symlinkSync(outside, join(reviewDir, "linked.png"));
		expect(
			readFramesSheetImage(project.dir, {
				ok: true,
				sheet: "review/frames-r0-12345678/linked.png",
			}),
		).toBeUndefined();

		// Non-PNG bytes rejected
		writeFileSync(join(reviewDir, "fake.png"), "not a png");
		expect(
			readFramesSheetImage(project.dir, {
				ok: true,
				sheet: "review/frames-r0-12345678/fake.png",
			}),
		).toBeUndefined();

		// Outside review/ rejected
		expect(
			readFramesSheetImage(project.dir, {
				ok: true,
				sheet: "outside.png",
			}),
		).toBeUndefined();
		expect(
			readFramesSheetImage(project.dir, {
				ok: true,
				sheet: "review/../outside.png",
			}),
		).toBeUndefined();

		// Ensure fishcutPiTools exposes subagent_review when runner is provided
		const tools = fishcutPiTools(
			project,
			() => true,
			join(project.dir, "test.sock"),
			undefined,
			project.dir,
			true,
			async () => "review ok",
		);
		expect(tools.some((t) => t.name === "subagent_review")).toBe(true);
	} finally {
		project.close();
		rmSync(folder, { recursive: true, force: true });
	}
});

test("fishcut_cli frames attaches image/png block alongside JSON text when sheet.png exists", async () => {
	const folder = mkdtempSync(join(tmpdir(), "fc-pi-cli-frames-"));
	const project = Project.open(
		folder,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "Frames CLI test", managed: true },
	);
	const reviewDir = join(project.dir, "review", "frames-r0-abcdef12");
	mkdirSync(reviewDir, { recursive: true });
	const pngBytes = Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
	]);
	writeFileSync(join(reviewDir, "sheet.png"), pngBytes);

	const runSpy = spyOn(piProductionCli, "runProductionCli").mockResolvedValue({
		ok: true,
		job: {
			id: "job_1",
			type: "frames.render",
			status: "complete",
			result: { sheet: "review/frames-r0-abcdef12/sheet.png" },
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
			"frames-call",
			{ argv: ["frames", "--wait"] },
			undefined,
			undefined,
			{} as ExtensionToolContext,
		);
		expect(res.isError).toBe(false);
		expect(res.content).toHaveLength(2);
		expect(res.content[0]).toMatchObject({ type: "text" });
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
