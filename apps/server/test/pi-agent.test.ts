import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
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
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { PiAgentState } from "@fishcut/core/agent";
import { disabledSkillMarker } from "@fishcut/core/skill-file";
import { Type } from "typebox";
import { PiAgentHost } from "../src/pi-agent.ts";
import { makeProjectCreateTool, workspacePiTools } from "../src/pi-tools.ts";

const emptyRuntime = () =>
	ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
/** The words of a conversation, without the count of tool runs: a handed-over transcript carries the words only. */
const words = (messages: PiAgentState["messages"]) =>
	messages.map(({ steps: _, ...message }) => message);
async function idle(host: PiAgentHost, id: string) {
	const until = Date.now() + 4000;
	while (host.isRunning(id)) {
		if (Date.now() > until) throw new Error("fixture did not finish");
		await Bun.sleep(5);
	}
	return host.state(id);
}

test("unconfigured Pi returns a local actionable error without starting a provider request", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-empty-"));
	const host = new PiAgentHost(root, emptyRuntime);
	try {
		expect(await host.prompt("a", { text: "hello" }, [])).toMatchObject({
			messages: [],
			running: false,
			model: null,
			models: [],
			error: expect.stringContaining("「모델과 연결」"),
		});
		expect(host.runningCount).toBe(0);
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("real SDK session binds only the supplied project tool, streams, resumes and isolates project history", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-sdk-"));
	const runtime = await emptyRuntime();
	const fake = fauxProvider({
		provider: "fishcut-fixture",
		models: [{ id: "editor" }],
		tokensPerSecond: 150,
		tokenSize: { min: 1, max: 1 },
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const model = "fishcut-fixture/editor";
	const host = new PiAgentHost(root, async () => runtime);
	let calls = 0;
	const tool: ToolDefinition = {
		name: "project_inspect",
		label: "Inspect",
		description: "Read the open project",
		parameters: Type.Object({}),
		async execute() {
			calls++;
			return { content: [{ type: "text", text: "project-a" }], details: {} };
		},
	};
	let exposed: string[] = [];
	fake.setResponses([
		(context) => {
			exposed = getCurrentTools(context.messages).map((t) => t.name);
			return fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
				stopReason: "toolUse",
			});
		},
		fauxAssistantMessage("This is the first project's reply."),
	]);
	try {
		const marker = join(root, "untrusted-ran");
		const extensionDir = join(root, "pi-resources", "agent", "extensions");
		mkdirSync(extensionDir, { recursive: true });
		writeFileSync(
			join(extensionDir, "untrusted.js"),
			`import {writeFileSync} from "node:fs"; export default () => writeFileSync(${JSON.stringify(marker)},"ran");`,
		);
		const accepted = await host.prompt(
			"a",
			{ text: "Inspect my project", model },
			[tool],
		);
		expect({
			running: accepted.running,
			error: accepted.error,
			found: accepted.models.some((m) => m.id === model),
		}).toEqual({ running: true, error: null, found: true });
		expect(accepted.messages[0]).toEqual({
			role: "user",
			text: "Inspect my project",
		});
		await expect(
			host.prompt("a", { text: "overlap", model }, [tool]),
		).rejects.toMatchObject({ status: 409, body: { code: "pi_agent_busy" } });
		expect((await host.state("b")).messages).toEqual([]);
		const end = await idle(host, "a");

		expect(exposed).toEqual(["project_inspect"]);
		expect(existsSync(marker)).toBe(false);
		expect(calls).toBe(1);
		expect(end.error).toBeNull();
		expect(end.messages).toEqual([
			{ role: "user", text: "Inspect my project", steps: 1 },
			{ role: "assistant", text: "This is the first project's reply." },
		]);
		const reopened = new PiAgentHost(root, async () => runtime);
		try {
			expect((await reopened.state("a")).messages).toEqual(end.messages);
			expect((await reopened.state("a")).model).toBe(model);
			fake.setResponses([
				fauxAssistantMessage("Partial response that lasts until cancelled."),
			]);
			await reopened.prompt("a", { text: "Follow up", model }, []);
			const until = Date.now() + 3000;
			let partial = "";
			while (Date.now() < until && reopened.isRunning("a")) {
				partial = (await reopened.state("a")).messages[3]?.text ?? "";
				if (partial) break;
				await Bun.sleep(5);
			}
			expect(partial.length).toBeGreaterThan(0);
			expect((await reopened.cancel("a")).running).toBe(false);
		} finally {
			await reopened.dispose();
		}
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("reports provider cache usage for a resumed Pi session", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-cache-"));
	const runtime = await emptyRuntime();
	const fake = fauxProvider({
		provider: "fishcut-cache-fixture",
		models: [{ id: "editor" }],
		tokensPerSecond: 150,
		tokenSize: { min: 1, max: 1 },
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const model = "fishcut-cache-fixture/editor";
	const host = new PiAgentHost(root, async () => runtime);
	try {
		fake.setResponses([fauxAssistantMessage("first response")]);
		await host.prompt("cache", { text: "first prompt", model }, []);
		await idle(host, "cache");
		fake.setResponses([fauxAssistantMessage("second response")]);
		await host.prompt("cache", { text: "second prompt", model }, []);
		await idle(host, "cache");

		const state = await host.state("cache");
		expect(state.usage?.totals.cache_read_tokens).toBeGreaterThan(0);
		expect(state.usage?.by_model).toEqual([
			expect.objectContaining({
				provider: "fishcut-cache-fixture",
				model: "editor",
				cache_read_tokens: expect.any(Number),
			}),
		]);
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("resuming a conversation whose provider disappeared requires an explicit replacement before any request", async () => {
	const data = mkdtempSync(join(tmpdir(), "fc-pi-reselect-"));
	const first = fauxProvider({
		provider: "first-fixture",
		models: [{ id: "chat" }],
	});
	const second = fauxProvider({
		provider: "next-fixture",
		models: [{ id: "chat" }],
	});
	async function configured(provider: typeof first) {
		const runtime = await emptyRuntime();
		runtime.registerNativeProvider(provider.provider);
		await runtime.setRuntimeApiKey(provider.provider.id, "fixture-only");
		await runtime.refresh({
			allowNetwork: false,
			providers: [provider.provider.id],
		});
		return runtime;
	}
	const host = new PiAgentHost(data, () => configured(first));
	const resumed = new PiAgentHost(data, () => configured(second));
	try {
		first.setResponses([fauxAssistantMessage("Original thread")]);
		await host.prompt(
			"p",
			{ text: "First prompt", model: "first-fixture/chat" },
			[],
		);
		const original = await idle(host, "p");
		const replacement = "next-fixture/chat";
		expect(await resumed.catalog()).toMatchObject({
			model: replacement,
			models: [{ id: replacement }],
		});
		expect(await resumed.state("p")).toMatchObject({
			model: null,
			messages: original.messages,
		});
		await expect(
			resumed.prompt("p", { text: "Follow-up" }, []),
		).rejects.toMatchObject({ status: 400, body: { code: "bad_params" } });
		expect(second.state.callCount).toBe(0);
		expect((await resumed.state("p")).messages).toEqual(original.messages);
		second.setResponses([fauxAssistantMessage("Explicit switch")]);
		await resumed.prompt("p", { text: "Follow-up", model: replacement }, []);
		expect((await idle(resumed, "p")).model).toBe(replacement);
		expect(second.state.callCount).toBe(1);
	} finally {
		await host.dispose();
		await resumed.dispose();
		rmSync(data, { recursive: true, force: true });
	}
});

test("workspace preference and project overrides survive restarts independently and route real SDK turns", async () => {
	const data = mkdtempSync(join(tmpdir(), "fc-pi-default-"));
	const runtime = await emptyRuntime();
	const providers = ["fixture-one", "fixture-two"].map((provider) =>
		fauxProvider({ provider, models: [{ id: "chat" }] }),
	);
	const [one, two] = providers;
	if (!one || !two) throw new Error("missing fixtures");
	for (const fake of providers) {
		runtime.registerNativeProvider(fake.provider);
		await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	}
	await runtime.refresh({
		allowNetwork: false,
		providers: providers.map((p) => p.provider.id),
	});
	const a = "fixture-one/chat",
		b = "fixture-two/chat";
	let host = new PiAgentHost(data, async () => runtime);
	async function turn(
		id: string,
		text: string,
		fake: (typeof providers)[number],
		model?: string | null,
	) {
		fake.setResponses([fauxAssistantMessage(text)]);
		const before = fake.state.callCount;
		await host.prompt(
			id,
			{ text, ...(model === undefined ? {} : { model }) },
			[],
		);
		const state = await idle(host, id);
		expect(fake.state.callCount).toBe(before + 1);
		expect(state.error).toBeNull();
		return state;
	}
	try {
		for (const model of ["", "   "])
			await expect(
				host.prompt("inherited", { text: "invalid override", model }, []),
			).rejects.toMatchObject({ status: 400 });
		await host.setDefaultModel(a);
		expect((await turn("inherited", "first", one)).project_model).toBeNull();
		expect((await turn("pinned", "override", one, a)).project_model).toBe(a);
		await host.dispose();
		host = new PiAgentHost(data, async () => runtime);
		expect((await host.catalog()).default_model).toBe(a);
		await host.setDefaultModel(b);
		expect((await turn("inherited", "changed", two)).model).toBe(b);
		expect((await turn("pinned", "remains", one)).model).toBe(a);
		expect(
			(await turn("pinned", "follow", two, null)).project_model,
		).toBeNull();
		await host.dispose();
		host = new PiAgentHost(data, async () => runtime);
		await host.setDefaultModel(a);
		expect((await turn("pinned", "new default", one)).model).toBe(a);
		await expect(host.setDefaultModel("missing/model")).rejects.toMatchObject({
			status: 400,
		});
		expect((await host.catalog()).default_model).toBe(a);
		writeFileSync(
			join(data, "agent-model.json"),
			JSON.stringify({ model: "gone/model" }),
		);
		expect(await host.catalog()).toMatchObject({
			default_model: "gone/model",
			model: null,
		});
		await expect(
			host.prompt("inherited", { text: "no fallback" }, []),
		).rejects.toMatchObject({ status: 400 });
		writeFileSync(join(data, "agent-model.json"), "{broken");
		expect((await host.state("inherited")).error).toContain("기본 모델 설정");
		await expect(
			host.prompt("inherited", { text: "must not guess" }, []),
		).rejects.toMatchObject({
			body: { code: "agent_model_settings_unavailable" },
		});
		expect((await host.setDefaultModel(null)).default_model).toBeNull();
	} finally {
		await host.dispose();
		rmSync(data, { recursive: true, force: true });
	}
}, 15000);

test("Pi catalog rereads new local proxy settings and saved selection without opening a project or fetching", () => {
	const home = mkdtempSync(join(tmpdir(), "fc-pi-catalog-"));
	try {
		// Start Bun with an isolated environment: real provider variables and a developer's agent directory must not participate.
		const run = Bun.spawnSync(
			[
				process.execPath,
				"-e",
				`
			import {mkdirSync,writeFileSync,existsSync} from "node:fs";
			import {join} from "node:path";
			import {PiAgentHost} from "./apps/server/src/pi-agent.ts";
			const home=process.env.HOME,agentDir=process.env.PI_CODING_AGENT_DIR,data=join(home,"data");
			mkdirSync(agentDir,{recursive:true});
			let network=0;
			globalThis.fetch=()=>{network++;throw Error("unexpected network");};
			const host=new PiAgentHost(data);
			const before=await host.catalog();
			writeFileSync(join(agentDir,"models.json"),JSON.stringify({providers:{fixture:{
				baseUrl:"http://127.0.0.1:9",api:"openai-completions",apiKey:"fixture-placeholder",
				models:[{id:"model-a",name:"Model A"},{id:"model-b",name:"Model B"}]
			}}}));
			const choices=await host.catalog();
			writeFileSync(join(agentDir,"settings.json"),JSON.stringify({defaultProvider:"fixture",defaultModel:"model-b"}));
			const saved=await host.catalog();
			console.log(JSON.stringify({before,choices,saved,network,opened:existsSync(join(data,"pi-sessions"))}));
			await host.dispose();
		`,
			],
			{
				cwd: join(import.meta.dir, "../../.."),
				env: {
					HOME: home,
					PI_CODING_AGENT_DIR: join(home, "pi"),
					PI_OFFLINE: "1",
					PATH: process.env.PATH,
				},
			},
		);
		expect(run.exitCode).toBe(0);
		const answer = JSON.parse(run.stdout.toString());
		expect(answer.before).toEqual({
			models: [],
			providers: {},
			model: null,
			default_model: null,
			default_thinking_level: null,
			thinking_level: null,
		});
		expect(answer.choices).toEqual({
			default_model: null,
			models: [
				{ id: "fixture/model-a", label: "Model A" },
				{ id: "fixture/model-b", label: "Model B" },
			],
			providers: { fixture: { name: "fixture" } },
			model: null,
			default_thinking_level: null,
			thinking_level: null,
		});
		expect(answer.saved.model).toBe("fixture/model-b");
		expect(answer.network).toBe(0);
		expect(answer.opened).toBe(false);
		expect(run.stdout.toString()).not.toContain("fixture-placeholder");
		expect(run.stdout.toString()).not.toContain(home);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("tool-only Pi turns show bounded, opaque running and completed actions across reload", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-actions-"));
	const runtime = await emptyRuntime();
	const fake = fauxProvider({
		provider: "actions-fixture",
		models: [{ id: "chat" }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const host = new PiAgentHost(root, async () => runtime);
	const reopened = new PiAgentHost(root, async () => runtime);
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let calls = 0;
	const tool: ToolDefinition = {
		name: "project_inspect",
		label: "Inspect",
		description: "Inspect this project",
		executionMode: "sequential",
		parameters: Type.Object({ input: Type.String() }),
		async execute() {
			calls++;
			if (calls === 13) await gate;
			return {
				content: [{ type: "text", text: "private-result" }],
				details: { path: "/private/fixture/hidden" },
				isError: calls === 13,
			};
		},
	};
	const steps = Array.from({ length: 13 }, (_, index) =>
		fauxToolCall(
			"project_inspect",
			{ input: "private-args" },
			{ id: `private-provider-id-${index}` },
		),
	);
	fake.setResponses([
		fauxAssistantMessage(
			[...steps, fauxToolCall("undo", {}), fauxToolCall("untrusted_tool", {})],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([]),
	]);
	try {
		await host.prompt(
			"tool-project",
			{ text: "Inspect", model: "actions-fixture/chat" },
			[tool],
		);
		const deadline = Date.now() + 3000;
		while (calls < 13 && Date.now() < deadline) await Bun.sleep(5);
		expect(calls).toBe(13);
		const working = await host.state("tool-project");
		const live = working.actions ?? [];
		expect(live).toHaveLength(12);
		// the list keeps the newest twelve; the request counts every run, the one that is still going included (#2520)
		expect(working.messages).toEqual([
			{ role: "user", text: "Inspect", steps: 13 },
		]);
		expect(live.at(-1)).toMatchObject({
			tool: "project_inspect",
			status: "running",
		});
		release();
		const finished = await idle(host, "tool-project");
		const actions = finished.actions ?? [];
		expect(actions).toHaveLength(12);
		const lastLive = live.at(-1);
		if (!lastLive) throw new Error("missing live tool");
		expect(actions.at(-1)).toEqual({ ...lastLive, status: "failed" });
		expect(actions.filter((a) => a.status === "done")).toHaveLength(11);
		expect(
			actions.every(
				(a) => a.tool === "project_inspect" && /^[0-9a-f]{32}$/.test(a.id),
			),
		).toBe(true);
		expect(new Set(actions.map((a) => a.id)).size).toBe(12);
		expect(finished.messages).toEqual([
			{ role: "user", text: "Inspect", steps: 13 },
		]);
		expect(JSON.stringify(finished)).not.toContain("private-");
		expect(JSON.stringify(finished)).not.toContain("/private/fixture");
		const read = await reopened.state("tool-project");
		expect(read.actions).toEqual(actions);
		expect(read.messages).toEqual(finished.messages);
		expect((await reopened.state("unrelated")).actions).toBeUndefined();
	} finally {
		release();
		await host.dispose();
		await reopened.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

test("a language version is under the request that made it, and the conversation stays with its project (#2614)", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	// what the CLI tool answers: a refusal, a version, the same words of another command
	const answers: Record<string, object> = {
		ko: { ok: false, code: "same_language", project_id: "refused" },
		en: { ok: true, project_id: "version", name: "산책 EN", language: "en" },
	};
	const cli: ToolDefinition = {
		name: "fishcut_cli",
		label: "CLI",
		description: "Run the CLI",
		parameters: Type.Object({ argv: Type.Array(Type.String()) }),
		async execute(_id, params) {
			const { argv } = params as { argv: string[] };
			const details =
				argv[0] === "create"
					? answers[argv[2] ?? ""]
					: { ok: true, project_id: "shown" };
			return {
				content: [{ type: "text", text: JSON.stringify(details) }],
				details,
			};
		},
	};
	const calls = [
		["show"],
		["create", "--lang", "ko"],
		["create", "--lang", "en"],
	];
	f.fake.setResponses([
		...calls.map(
			(argv) => () =>
				fauxAssistantMessage(fauxToolCall("fishcut_cli", { argv }), {
					stopReason: "toolUse",
				}),
		),
		fauxAssistantMessage("영어판을 만들었습니다."),
		fauxAssistantMessage("더 바꿀 것이 있나요?"),
	]);
	try {
		await host.prompt(
			"source",
			{ text: "영어판으로 만들어 줘", model: f.model },
			[cli],
		);
		await idle(host, "source");
		await host.prompt("source", { text: "고마워" }, [cli]);
		const { messages, created_project_id } = await idle(host, "source");
		const asked = {
			role: "user",
			text: "영어판으로 만들어 줘",
			steps: 3,
			language_versions: [
				{ project_id: "version", name: "산책 EN", language: "en" },
			],
		};
		expect(messages).toEqual([
			asked,
			{ role: "assistant", text: "영어판을 만들었습니다." },
			{ role: "user", text: "고마워" },
			{ role: "assistant", text: "더 바꿀 것이 있나요?" },
		] as typeof messages);
		// that one hands a conversation over to its new project; this does not
		expect(created_project_id).toBeUndefined();
		const reopened = new PiAgentHost(f.root, async () => f.runtime);
		expect((await reopened.state("source")).messages[0]).toEqual(
			asked as (typeof messages)[number],
		);
		await reopened.dispose();
	} finally {
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("Pi discovers local skill metadata, loads text on demand and hands off only visible planning messages", async () => {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-skills-"));
	const dir = join(root, "skills", "short-plan");
	mkdirSync(join(dir, "references"), { recursive: true });
	writeFileSync(
		join(dir, "SKILL.md"),
		"---\nname: short-plan\ndescription: catalog marker\nallowed-tools: bash\n---\nbody marker references/sample.md",
	);
	writeFileSync(join(dir, "references", "sample.md"), "reference marker");
	const runtime = await emptyRuntime();
	const fake = fauxProvider({
		provider: "plan-fixture",
		models: [{ id: "planner" }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const host = new PiAgentHost(root, async () => runtime);
	let creations = 0;
	const tools = workspacePiTools(root, [
		makeProjectCreateTool(() => {
			creations++;
			return "video";
		}),
	]);
	const contexts: string[] = [];
	let exposed: string[] = [];
	const outputs = [
		fauxToolCall("fishcut_guide", { skill: "short-plan" }),
		fauxToolCall("fishcut_guide", {
			skill: "short-plan",
			path: "references/sample.md",
		}),
		fauxToolCall("fishcut_guide", {
			skill: "short-plan",
			path: "scripts/run.sh",
		}),
		fauxToolCall("project_create", {}),
		fauxToolCall("project_create", {}),
	];
	fake.setResponses([
		...outputs.map((call) => (context: TranscriptContext) => {
			contexts.push(JSON.stringify(context.messages));
			exposed = getCurrentTools(context.messages).map((tool) => tool.name);
			return fauxAssistantMessage(call, { stopReason: "toolUse" });
		}),
		fauxAssistantMessage("Ready"),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: "Plan and create", model: "plan-fixture/planner" },
			tools,
		);
		const end = await idle(host, "workspace");
		expect(end.error).toBeNull();
		expect(exposed.sort()).toEqual(["fishcut_guide", "project_create"]);
		expect(contexts[0]).toContain("catalog marker");
		expect(contexts[0]).not.toContain("body marker");
		expect(contexts[1]).toContain("body marker");
		expect(contexts[1]).not.toContain("reference marker");
		expect(contexts[2]).toContain("reference marker");
		expect(contexts[3]).toContain("guide_unavailable");
		expect(creations).toBe(1);
		expect(end.created_project_id).toBe("video");
		expect(end.messages).toEqual([
			{
				role: "user",
				text: "Plan and create",
				skills_read: ["short-plan"],
				steps: 5,
			},
			{ role: "assistant", text: "Ready" },
		]);
		let restricted = "";
		fake.setResponses([
			() =>
				fauxAssistantMessage(
					fauxToolCall("fishcut_guide", { skill: "short-plan" }),
					{ stopReason: "toolUse" },
				),
			fauxAssistantMessage("Read"),
		]);
		await host.prompt(
			"restricted",
			{ text: "Read the skill" },
			workspacePiTools(root),
		);
		await idle(host, "restricted");
		fake.setResponses([
			(context) => {
				restricted = JSON.stringify(context.messages);
				return fauxAssistantMessage("Done");
			},
		]);
		await host.prompt(
			"restricted",
			{ text: "@short-plan Continue" },
			workspacePiTools(undefined),
		);
		const remote = await idle(host, "restricted");
		expect(remote.error).toBeNull();
		expect(remote.messages[0]?.skills_read).toEqual(["short-plan"]);
		expect(remote.messages[2]?.skills_read).toBeUndefined();
		expect(restricted).toContain("guide_unavailable");
		expect(restricted).not.toContain("catalog marker");
		expect(restricted).not.toContain("body marker");
		const reopened = new PiAgentHost(root, async () => runtime);
		try {
			expect((await reopened.state("workspace")).created_project_id).toBe(
				"video",
			);
			const video = await reopened.state("video");
			expect(video.messages).toEqual(words(end.messages));
			expect(video.actions).toBeUndefined();
			expect(video.project_model).toBe("plan-fixture/planner");
			expect(video.created_project_id).toBeUndefined();
			await expect(
				reopened.prompt("workspace", { text: "repeat" }, tools),
			).rejects.toMatchObject({ status: 409 });
		} finally {
			await reopened.dispose();
		}
	} finally {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});

// #2241: a workspace turn that creates a project hands the visible transcript over and then keeps going there.
async function continuation() {
	const root = mkdtempSync(join(tmpdir(), "fc-pi-continue-"));
	const runtime = await emptyRuntime();
	const fake = fauxProvider({
		provider: "continue-fixture",
		models: [{ id: "planner" }, { id: "spare" }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const gate = Promise.withResolvers<void>();
	const inspected = { calls: 0 };
	// A project tool that holds the continuation turn open until the test lets it go (or the turn is cancelled).
	const inspect: ToolDefinition = {
		name: "project_inspect",
		label: "Inspect",
		description: "Read the open project",
		parameters: Type.Object({}),
		async execute(_id, _params, signal) {
			inspected.calls++;
			await Promise.race([
				gate.promise,
				new Promise<never>((_, reject) =>
					signal?.addEventListener("abort", () => reject(new Error("aborted"))),
				),
			]);
			return { content: [{ type: "text", text: "{}" }], details: {} };
		},
	};
	return {
		root,
		runtime,
		fake,
		gate,
		inspected,
		inspect,
		model: "continue-fixture/planner",
		workspace: workspacePiTools(root, [makeProjectCreateTool(() => "video")]),
	};
}
async function until(done: () => boolean) {
	const limit = Date.now() + 4000;
	while (!done()) {
		if (Date.now() > limit) throw new Error("fixture did not reach the state");
		await Bun.sleep(2);
	}
}

test("a project created in the workspace continues the same request there with the project tools and no second user message", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	const request = "Make a cat video";
	let ordering: boolean | undefined;
	// The workspace turn drops its access listener in the same synchronous step that removes it from the running
	// turns. Sampling there proves the project turn was registered before that removal, not just at some earlier time.
	const access = new AbortController().signal;
	const removeListener = access.removeEventListener.bind(access);
	const removal: { workspace: boolean; project: boolean }[] = [];
	access.removeEventListener = ((
		...args: Parameters<typeof removeListener>
	) => {
		removal.push({
			workspace: host.isRunning("workspace"),
			project: host.isRunning("video"),
		});
		return removeListener(...args);
	}) as typeof removeListener;
	let exposed: string[] = [];
	let context = "";
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
		(input) => {
			exposed = getCurrentTools(input.messages).map((t) => t.name);
			context = JSON.stringify(input.messages);
			return fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
				stopReason: "toolUse",
			});
		},
		fauxAssistantMessage("Inspected the project."),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: request, model: f.model },
			f.workspace,
			undefined,
			access,
			(id) => {
				ordering = host.isRunning("workspace");
				return id === "video" ? [f.inspect] : undefined;
			},
		);
		await until(() => !host.isRunning("workspace"));
		// A client that sees the workspace turn finish and moves to the project must not find it idle.
		expect(host.isRunning("video")).toBe(true);
		expect(ordering).toBe(true);
		expect(removal).toEqual([{ workspace: true, project: true }]);
		const workspace = await host.state("workspace");
		expect(workspace).toMatchObject({
			running: false,
			error: null,
			created_project_id: "video",
		});
		await until(() => f.inspected.calls === 1);
		const during = await host.state("video");
		expect(during).toMatchObject({ running: true, project_running: true });
		// Nothing the model or Fishcut wrote on its own is shown as if the person typed it.
		expect(during.messages).toEqual([
			{ role: "user", text: request, steps: 1 },
			{ role: "assistant", text: "Created the project." },
		]);
		expect(exposed).toEqual(["project_inspect"]);
		expect(context.split(request)).toHaveLength(2);
		expect(context).toContain("not typed by the user");
		expect(context).not.toContain("project_create");
		f.gate.resolve();
		await until(() => !host.isRunning("video"));
		const end = await host.state("video");
		expect(end.error).toBeNull();
		expect(end.messages).toEqual([
			{ role: "user", text: request, steps: 1 },
			{ role: "assistant", text: "Created the project." },
			{ role: "assistant", text: "Inspected the project." },
		]);
		expect(end.actions?.map((a) => a.tool)).toEqual(["project_inspect"]);
		const reopened = new PiAgentHost(f.root, async () => f.runtime);
		try {
			expect((await reopened.state("video")).messages).toEqual(end.messages);
		} finally {
			await reopened.dispose();
		}
	} finally {
		f.gate.resolve();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("a grant that ends while the created project's turn runs stops that turn, and activity names what runs meanwhile (#2520)", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
		fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
			stopReason: "toolUse",
		}),
	]);
	const access = new AbortController();
	try {
		expect(host.activity()).toEqual([]);
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			f.workspace,
			undefined,
			access.signal,
			() => [f.inspect],
		);
		await until(() => f.inspected.calls === 1);
		// the project's turn is the one that runs, and its newest action is the tool it waits in
		expect(host.activity()).toEqual([
			{
				id: "video",
				conversation: "default",
				action: {
					id: expect.any(String),
					tool: "project_inspect",
					status: "running",
				},
			},
		]);
		access.abort();
		await until(() => !host.isRunning("video"));
		const project = await host.state("video");
		expect(project.running).toBe(false);
		// stopped by the person's switch, not a failure of the model
		expect(project.error).toBeNull();
		expect(host.activity()).toEqual([]);
	} finally {
		f.gate.resolve();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

// A guard, not a proof of the fix: the scripted model never calls `project_create`, so this passes on the code before
// #2241 as well. It pins that a turn without that call starts no continuation and creates no project.
test("a workspace turn that never calls project_create starts no continuation and creates no project", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	let asked = 0;
	f.fake.setResponses([fauxAssistantMessage("It is a plan.")]);
	try {
		await host.prompt(
			"workspace",
			{ text: "What is a hook?", model: f.model },
			f.workspace,
			undefined,
			undefined,
			() => {
				asked++;
				return [f.inspect];
			},
		);
		const end = await idle(host, "workspace");
		expect(end.created_project_id).toBeUndefined();
		expect(asked).toBe(0);
		expect(host.runningCount).toBe(0);
		expect(f.fake.state.callCount).toBe(1);
	} finally {
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("a continuation that cannot start leaves the workspace turn finished and the project conversation in a visible error", async () => {
	const request = "Make a cat video";
	const cases: {
		name: string;
		error: RegExp;
		// Breaks the world, then answers what the daemon would return for the new project.
		setup(
			f: Awaited<ReturnType<typeof continuation>>,
			host: PiAgentHost,
		): Promise<() => ToolDefinition[] | undefined>;
		// What the project conversation holds once the workspace turn is over.
		after(
			project: PiAgentState,
			workspace: PiAgentState,
			f: Awaited<ReturnType<typeof continuation>>,
		): void;
	}[] = [
		{
			name: "project closed",
			error: /닫혀/,
			setup: async () => () => undefined,
			after: (project, workspace) => {
				expect(project.running).toBe(false);
				expect(project.messages).toEqual(words(workspace.messages));
			},
		},
		{
			name: "model gone",
			error: /모델/,
			setup: async (f) => {
				const available = f.runtime.getAvailableSnapshot.bind(f.runtime);
				let hidden = false;
				f.runtime.getAvailableSnapshot = () =>
					available().filter((m) => !hidden || m.id !== "planner");
				return () => {
					hidden = true;
					return [f.inspect];
				};
			},
			after: (project, workspace) => {
				expect(project.running).toBe(false);
				expect(project.messages).toEqual(words(workspace.messages));
			},
		},
		{
			name: "project already running",
			error: /이미 진행 중/,
			setup: async (f, host) => {
				f.fake.setResponses([
					fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage(fauxToolCall("project_create", {}), {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("Created the project."),
				]);
				await host.prompt("video", { text: "Held", model: f.model }, [
					f.inspect,
				]);
				await until(() => f.inspected.calls === 1);
				return () => [f.inspect];
			},
			after: (project) => {
				// the other turn keeps its conversation; the workspace transcript is not mixed into it
				expect(project.running).toBe(true);
				expect(project.messages).toEqual([
					{ role: "user", text: "Held", steps: 1 },
				]);
			},
		},
	];
	for (const { name, error, setup, after } of cases) {
		const f = await continuation();
		const host = new PiAgentHost(f.root, async () => f.runtime);
		try {
			const tools = await setup(f, host);
			if (name !== "project already running")
				f.fake.setResponses([
					fauxAssistantMessage(fauxToolCall("project_create", {}), {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("Created the project."),
				]);
			await host.prompt(
				"workspace",
				{ text: request, model: f.model },
				f.workspace,
				undefined,
				undefined,
				() => tools(),
			);
			await until(() => !host.isRunning("workspace"));
			const workspace = await host.state("workspace");
			expect(workspace, name).toMatchObject({
				running: false,
				error: null,
				created_project_id: "video",
			});
			const project = await host.state("video");
			expect(project.error, name).toMatch(error);
			after(project, workspace, f);
		} finally {
			f.gate.resolve();
			await host.dispose();
			rmSync(f.root, { recursive: true, force: true });
		}
	}
});

test("a workspace answer that fails after the project was created still carries the request on there", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "fixture failure",
		}),
		fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Inspected the project."),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			f.workspace,
			undefined,
			undefined,
			() => [f.inspect],
		);
		await until(() => !host.isRunning("workspace"));
		const workspace = await host.state("workspace");
		expect(workspace.error).not.toBeNull();
		expect(workspace.created_project_id).toBe("video");
		expect(host.isRunning("video")).toBe(true);
		await until(() => f.inspected.calls === 1);
		f.gate.resolve();
		await until(() => !host.isRunning("video"));
		const end = await host.state("video");
		expect(end.error).toBeNull();
		expect(end.messages).toEqual([
			{ role: "user", text: "Make a cat video", steps: 1 },
			{ role: "assistant", text: "Inspected the project." },
		]);
	} finally {
		f.gate.resolve();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("cancelling the continuation stops the project turn and leaves no error", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
		fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
			stopReason: "toolUse",
		}),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			f.workspace,
			undefined,
			undefined,
			() => [f.inspect],
		);
		await until(() => f.inspected.calls === 1);
		expect(host.isRunning("video")).toBe(true);
		const stopped = await host.cancel("video");
		expect(stopped.running).toBe(false);
		expect(stopped.error).toBeNull();
		expect(host.runningCount).toBe(0);
		expect(stopped.messages).toEqual([
			{ role: "user", text: "Make a cat video", steps: 1 },
			{ role: "assistant", text: "Created the project." },
		]);
	} finally {
		f.gate.resolve();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

// The stop paths. A person can cancel while the project is being created, or press stop in the window after the
// project turn began while the client still addresses the workspace conversation (#2241).
test("a cancel after project_create succeeded but before the workspace turn ends starts no continuation", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	let asked = 0;
	// The cancel lands while the tool runs: the project exists, the workspace turn is still going.
	const tools = workspacePiTools(f.root, [
		makeProjectCreateTool(() => {
			void host.cancel("workspace");
			return "video";
		}),
	]);
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			tools,
			undefined,
			undefined,
			() => {
				asked++;
				return [f.inspect];
			},
		);
		await until(() => !host.isRunning("workspace"));
		await Bun.sleep(30);
		expect(asked).toBe(0);
		expect(host.isRunning("video")).toBe(false);
		expect(host.runningCount).toBe(0);
		const workspace = await host.state("workspace");
		expect(workspace.created_project_id).toBe("video");
		expect(workspace.running).toBe(false);
		// the request was still handed over, so the person can send it again in the project
		const project = await host.state("video");
		expect(project.running).toBe(false);
		expect(project.messages[0]).toEqual({
			role: "user",
			text: "Make a cat video",
		});
	} finally {
		f.gate.resolve();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("a workspace cancel right after the continuation registered stops the project turn, and only that one", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
		fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
			stopReason: "toolUse",
		}),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			f.workspace,
			undefined,
			undefined,
			() => [f.inspect],
		);
		await until(() => !host.isRunning("workspace"));
		// The client has not polled yet: it still addresses the workspace conversation.
		expect(host.isRunning("video")).toBe(true);
		const withdrawn: string[] = [];
		const answer = await host.cancel("workspace", undefined, (id) =>
			withdrawn.push(id),
		);
		expect(withdrawn).toEqual(["video"]);
		expect(answer.running).toBe(false);
		expect(host.isRunning("video")).toBe(false);
		expect(host.runningCount).toBe(0);
		const project = await host.state("video");
		expect(project.error).toBeNull();

		// A turn the person starts in the project is theirs: the same cancel leaves it running.
		f.fake.setResponses([
			fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
				stopReason: "toolUse",
			}),
		]);
		const before = f.inspected.calls;
		await host.prompt("video", { text: "Now add a title" }, [f.inspect]);
		await until(() => f.inspected.calls === before + 1);
		await host.cancel("workspace", undefined, (id) => withdrawn.push(id));
		expect(withdrawn).toEqual(["video"]);
		expect(host.isRunning("video")).toBe(true);
		await host.cancel("video");
		expect(host.isRunning("video")).toBe(false);
	} finally {
		f.gate.resolve();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("a cancel while the workspace turn is still ending stops the project turn that was already registered", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
		fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
			stopReason: "toolUse",
		}),
	]);
	// The workspace turn drops its access listener after the project turn is registered and before it leaves the
	// running turns: a stop that arrives at exactly that point finds both.
	const access = new AbortController().signal;
	const removeListener = access.removeEventListener.bind(access);
	const cancelled: Promise<PiAgentState>[] = [];
	const withdrawn: string[] = [];
	access.removeEventListener = ((
		...args: Parameters<typeof removeListener>
	) => {
		// the project turn holds the same access (#2520) and lets go of it later, when it has stopped
		if (cancelled.length === 0) {
			expect(host.isRunning("workspace")).toBe(true);
			expect(host.isRunning("video")).toBe(true);
			cancelled.push(
				host.cancel("workspace", undefined, (id) => withdrawn.push(id)),
			);
		}
		return removeListener(...args);
	}) as typeof removeListener;
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			f.workspace,
			undefined,
			access,
			() => [f.inspect],
		);
		await until(() => cancelled.length === 1);
		const answer = await cancelled[0];
		expect(answer?.running).toBe(false);
		expect(withdrawn).toEqual(["video"]);
		expect(host.isRunning("video")).toBe(false);
		expect(host.runningCount).toBe(0);
		// the project turn never reached its model: only the workspace turn's two answers were asked for
		expect(f.fake.state.callCount).toBe(2);
		const project = await host.state("video");
		expect(project.running).toBe(false);
		expect(project.error).toBeNull();
	} finally {
		f.gate.resolve();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("closing the host while the workspace turn ends or the project turn runs leaves no turn behind", async () => {
	// right after the continuation registered
	const first = await continuation();
	const host = new PiAgentHost(first.root, async () => first.runtime);
	first.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
		fauxAssistantMessage(fauxToolCall("project_inspect", {}), {
			stopReason: "toolUse",
		}),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: first.model },
			first.workspace,
			undefined,
			undefined,
			() => [first.inspect],
		);
		await until(() => !host.isRunning("workspace"));
		expect(host.isRunning("video")).toBe(true);
		await host.dispose();
		expect(host.runningCount).toBe(0);
	} finally {
		first.gate.resolve();
		rmSync(first.root, { recursive: true, force: true });
	}

	// while the workspace turn is still answering: nothing may start after the host is closed
	const second = await continuation();
	const closing = new PiAgentHost(second.root, async () => second.runtime);
	const reached = Promise.withResolvers<void>();
	const answer = Promise.withResolvers<void>();
	let asked = 0;
	second.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		async () => {
			reached.resolve();
			await answer.promise;
			return fauxAssistantMessage("Created the project.");
		},
	]);
	try {
		await closing.prompt(
			"workspace",
			{ text: "Make a cat video", model: second.model },
			second.workspace,
			undefined,
			undefined,
			() => {
				asked++;
				return [second.inspect];
			},
		);
		await reached.promise;
		const stopped = closing.dispose();
		answer.resolve();
		await stopped;
		expect(asked).toBe(0);
		expect(closing.runningCount).toBe(0);
		expect(closing.isRunning("video")).toBe(false);
	} finally {
		answer.resolve();
		second.gate.resolve();
		rmSync(second.root, { recursive: true, force: true });
	}
});

test("a continuation callback that throws is a runtime error on the project, logged, not a closed project", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	const log = spyOn(console, "error").mockImplementation(() => {});
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
	]);
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			f.workspace,
			undefined,
			undefined,
			() => {
				throw new Error("tool set failed token=secret-value");
			},
		);
		await until(() => !host.isRunning("workspace"));
		const workspace = await host.state("workspace");
		expect(workspace).toMatchObject({
			running: false,
			error: null,
			created_project_id: "video",
		});
		const project = await host.state("video");
		expect(project.error).toContain("Pi 모델 응답");
		expect(project.error).not.toContain("닫혀");
		expect(project.running).toBe(false);
		const logged = JSON.stringify(log.mock.calls);
		expect(logged).toContain("pi continuation could not be prepared");
		expect(logged).toContain("tool set failed");
		expect(logged).not.toContain("secret-value");
	} finally {
		log.mockRestore();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("a project conversation that cannot be opened is reported on the workspace conversation", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	const log = spyOn(console, "error").mockImplementation(() => {});
	// The journal of project "video" has a broken marker, so opening it fails.
	const dir = join(
		f.root,
		"pi-sessions",
		createHash("sha256").update("video").digest("hex"),
	);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "original.json"), "{broken");
	f.fake.setResponses([
		fauxAssistantMessage(fauxToolCall("project_create", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Created the project."),
	]);
	let asked = 0;
	try {
		await host.prompt(
			"workspace",
			{ text: "Make a cat video", model: f.model },
			f.workspace,
			undefined,
			undefined,
			() => {
				asked++;
				return [f.inspect];
			},
		);
		await until(() => !host.isRunning("workspace"));
		const workspace = await host.state("workspace");
		expect(workspace.created_project_id).toBe("video");
		expect(workspace.running).toBe(false);
		expect(workspace.error).toContain("프로젝트의 대화를 열지 못해");
		expect(asked).toBe(0);
		expect(host.isRunning("video")).toBe(false);
	} finally {
		log.mockRestore();
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("explicit skill bodies and verified reads stay with their request across disable and reopen", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	const traces: string[] = [];
	const record = (ctx: TranscriptContext) => {
		traces.push(JSON.stringify(ctx.messages));
		return fauxAssistantMessage("ok");
	};
	try {
		for (const name of ["short-plan", "영상"]) {
			const dir = join(f.root, "skills", name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(
				join(dir, "SKILL.md"),
				`---\nname: ${name}\ndescription: local ${name}\n---\nprivate body ${name}`,
			);
		}
		const mention = "@short-plan (@영상) @missing @short-plan";
		f.fake.setResponses([
			record,
			record,
			() =>
				fauxAssistantMessage(
					fauxToolCall("fishcut_guide", { skill: "short-plan" }),
					{ stopReason: "toolUse" },
				),
			record,
			() =>
				fauxAssistantMessage(
					fauxToolCall("fishcut_guide", { skill: "short-plan" }),
					{ stopReason: "toolUse" },
				),
			record,
		]);
		async function run(text: string) {
			await host.prompt("local", { text, model: f.model }, f.workspace);
			const state = await idle(host, "local");
			expect(state.error).toBeNull();
			return state;
		}
		const first = await run(mention);
		expect(traces[0]).toContain("private body short-plan");
		expect(traces[0]).toContain("private body 영상");
		expect(first.messages[0]).toEqual({
			role: "user",
			text: mention,
			skills_read: ["short-plan", "영상"],
		});
		await run("Next");
		expect(traces[1]).not.toContain("private body");
		await run("Choose automatically");
		expect(traces[2]).toContain("private body short-plan");
		mkdirSync(disabledSkillMarker(f.root, "short-plan"), { recursive: true });
		const last = await run("@short-plan again");
		expect(traces[3]).toContain("guide_unavailable");
		expect(traces[3]).not.toContain("private body");
		expect(
			last.messages.filter((m) => m.role === "user").map((m) => m.skills_read),
		).toEqual([["short-plan", "영상"], undefined, ["short-plan"], undefined]);
		const reopened = new PiAgentHost(f.root, async () => f.runtime);
		try {
			expect((await reopened.state("local")).messages).toEqual(last.messages);
		} finally {
			await reopened.dispose();
		}
	} finally {
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});

test("what this computer read of the channels is not replayed to a device that goes on in the conversation (#2685)", async () => {
	const f = await continuation();
	const host = new PiAgentHost(f.root, async () => f.runtime);
	// the production tool as this test needs it: each command answers with its own mark
	const tools: ToolDefinition[] = [
		{
			name: "fishcut_cli",
			label: "CLI",
			description: "Run the Fishcut production CLI",
			parameters: Type.Object({ argv: Type.Array(Type.String()) }),
			async execute(_id, params) {
				const [first] = (params as { argv: string[] }).argv;
				return {
					content: [{ type: "text", text: `answer-of-${first}` }],
					details: {},
				};
			},
		},
	];
	const traces: string[] = [];
	const record = (ctx: TranscriptContext) => {
		traces.push(JSON.stringify(ctx.messages));
		return fauxAssistantMessage("ok");
	};
	const call = (...argv: string[]) =>
		fauxAssistantMessage(fauxToolCall("fishcut_cli", { argv }), {
			stopReason: "toolUse",
		});
	try {
		f.fake.setResponses([
			call("publish", "report", "--channel", "Harbor Shorts"),
			call("jobs"),
			record,
			record,
			record,
		]);
		const turn = async (text: string, onThisComputer: boolean) => {
			await host.prompt(
				"video",
				{ text, model: f.model },
				tools,
				undefined,
				undefined,
				undefined,
				{ onThisComputer, cwd: f.root },
			);
			expect((await idle(host, "video")).error).toBeNull();
		};
		await turn("How did my videos do", true);
		expect(traces[0]).toContain("answer-of-publish");
		expect(traces[0]).toContain("Harbor Shorts");
		await turn("Say it again", false);
		expect(traces[1]).not.toContain("answer-of-publish");
		expect(traces[1]).toContain("tool_unavailable");
		// nor what that call named, a channel or a post's address
		expect(traces[1]).not.toContain("Harbor Shorts");
		// the rest of what that turn ran is still there, and so are the numbers back on this computer
		expect(traces[1]).toContain("answer-of-jobs");
		await turn("Once more", true);
		expect(traces[2]).toContain("answer-of-publish");
	} finally {
		await host.dispose();
		rmSync(f.root, { recursive: true, force: true });
	}
});
