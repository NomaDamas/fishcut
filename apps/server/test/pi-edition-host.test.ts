// How a conversation hands a 새 판's request over (#2725, #2778): the real agent host with a scripted model. The daemon,
// the CLI and the folders are pi-edition.test.ts and pi-edition.e2e.test.ts. Every video is invented.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Context,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
	ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type Continuation, PiAgentHost } from "../src/pi-agent.ts";

const MODEL = "fixture/model";
const SOURCE = "video";
const EDITION = "edition";

/** What `create --edition` answers in a video's conversation: the same request goes on in the new project. */
const cli = {
	name: "fishcut_cli",
	label: "cli",
	description: "cli",
	parameters: Type.Object({ argv: Type.Array(Type.String()) }),
	async execute() {
		const answer = {
			ok: true,
			project_id: EDITION,
			continue_in_project: EDITION,
		};
		return {
			content: [{ type: "text", text: JSON.stringify(answer) }],
			details: answer,
		};
	},
} as unknown as ToolDefinition;

const said = (message: Context["messages"][number] | undefined) =>
	JSON.stringify(message?.content ?? "");
/** Pi asking the model to sum up a conversation that grew too long. */
const summing = (context: Context) =>
	said(context.messages.at(-1)).includes("<conversation>");
/** The turn that carries a request on has the daemon's notice instead of words of the person. */
const carriedOn = (context: Context) =>
	context.messages.some((m) => said(m).includes("Fishcut notice"));

async function fixture(contextWindow?: number) {
	const root = mkdtempSync(join(tmpdir(), "fc-edition-host-"));
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const fake = fauxProvider({
		provider: "fixture",
		models: [{ id: "model", ...(contextWindow ? { contextWindow } : {}) }],
	});
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "fixture-only");
	await runtime.refresh({ allowNetwork: false, providers: [fake.provider.id] });
	const host = new PiAgentHost(root, async () => runtime);
	const script = (answer: (context: Context) => unknown) =>
		fake.setResponses(
			Array.from({ length: 80 }, () => answer) as Parameters<
				typeof fake.setResponses
			>[0],
		);
	const idle = async (...ids: string[]) => {
		const until = Date.now() + 10_000;
		while (ids.some((id) => host.isRunning(id))) {
			if (Date.now() > until) throw new Error("fixture did not finish");
			await Bun.sleep(5);
		}
	};
	/** A request of the video's conversation; the new project's turn gets `continuation`'s tools. */
	const ask = (text: string, continuation: Continuation = () => [cli]) =>
		host.prompt(
			SOURCE,
			{ text, model: MODEL },
			[cli],
			undefined,
			undefined,
			continuation,
		);
	const close = async () => {
		await host.dispose();
		rmSync(root, { recursive: true, force: true });
	};
	return { host, script, idle, ask, close };
}

const makeEdition = () =>
	fauxAssistantMessage(
		fauxToolCall("fishcut_cli", { argv: ["create", "--edition"] }),
		{ stopReason: "toolUse" },
	);

// Pi looks at the usage of the last answer before a turn. The source's counts what does not come over (its system
// prompt, its tool results), so a long conversation was summarized before the 새 판's first answer (#2778).
test("the answers copied into a 새 판 carry no usage, so its long conversation is not summarized before it answers", async () => {
	// the window less Pi's reserve of 16,384 is 43,616; what it keeps of a summarized conversation is about 80,000 characters
	const { host, script, idle, ask, close } = await fixture(60_000);
	let carried: Context | undefined;
	let making = false;
	try {
		script((context) => {
			if (summing(context)) return fauxAssistantMessage("요약.");
			if (carriedOn(context)) {
				carried = context;
				return fauxAssistantMessage("이어 갑니다.");
			}
			if (!making) return fauxAssistantMessage("네.");
			if (context.messages.at(-1)?.role !== "toolResult") return makeEdition();
			// the last answer is what takes the conversation over the line
			return fauxAssistantMessage("가".repeat(60_000));
		});
		for (let i = 0; i < 13; i++) {
			await ask(`메모 ${i} ${"말 ".repeat(3_900)}`);
			await idle(SOURCE);
		}
		making = true;
		await ask("새 판 만들어 줘");
		await idle(SOURCE, EDITION);
		// every earlier word is still there as it was said, not as a summary of it
		expect(
			carried?.messages.some(
				(m) => m.role === "user" && said(m).includes("메모 0 "),
			),
		).toBe(true);
		const edition = await host.state(EDITION);
		expect(edition.error).toBeNull();
		// what the new conversation says it used is its own answer's, not the source's
		const source = await host.state(SOURCE);
		expect(edition.usage?.totals.total_tokens as number).toBeLessThan(
			source.usage?.totals.total_tokens as number,
		);
		expect(edition.usage?.by_model).toHaveLength(1);
	} finally {
		await close();
	}
}, 60_000);

// The window gives a person's words back to the composer unless the state says the request went to another project
// (`draftAfterTurn`), so the earlier request's `created_project_id` must not stand beside this one's failure (#2778).
test("a request that cannot start after a 새 판 names no project of the one before", async () => {
	const { host, script, idle, ask, close } = await fixture();
	try {
		script((context) => {
			if (carriedOn(context)) return fauxAssistantMessage("이어 갑니다.");
			return context.messages.at(-1)?.role === "toolResult"
				? fauxAssistantMessage("만들었습니다.")
				: makeEdition();
		});
		await ask("새 판 만들어 줘");
		await idle(SOURCE, EDITION);
		expect((await host.state(SOURCE)).created_project_id).toBe(EDITION);
		await expect(
			host.prompt(SOURCE, { text: "고마워", model: "fixture/gone" }, [cli]),
		).rejects.toThrow("모델");
		const state = await host.state(SOURCE);
		expect(state.created_project_id).toBeUndefined();
		// the words never reached the conversation, so the composer has to keep them
		expect(state.messages.map((m) => m.text)).not.toContain("고마워");
	} finally {
		await close();
	}
}, 30_000);

// A video's conversation stays on its video, so it would not see a failure the new project's conversation holds (#2778).
const NOT_GONE_ON = "새 판에서 요청을 이어 가지 못했습니다.";
const gate = () => {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { opened, open };
};
const failed = () =>
	fauxAssistantMessage("", {
		stopReason: "error",
		errorMessage: "model is down",
	});

test("why a request did not go on in the 새 판 is said in the video's conversation too", async () => {
	const cases: {
		why: string;
		continuation?: Continuation;
		carried?: () => unknown;
		/** The person opens the 새 판 and talks there while the video's conversation still answers. */
		talkedTo?: boolean;
	}[] = [
		{ why: "새 판의 대화에 이미", talkedTo: true },
		{ why: "새 판이 닫혀", continuation: () => undefined },
		{
			why: "tools cannot be made",
			continuation: () => {
				throw new Error("tools cannot be made");
			},
		},
		{ why: "model is down", carried: failed },
	];
	for (const { why, continuation, carried, talkedTo } of cases) {
		const { host, script, idle, ask, close } = await fixture();
		try {
			script(async (context) => {
				if (carriedOn(context))
					return carried?.() ?? fauxAssistantMessage("이어 갑니다.");
				if (said(context.messages.at(-1)).includes("여기서 할게"))
					return fauxAssistantMessage("네.");
				if (context.messages.at(-1)?.role !== "toolResult")
					return makeEdition();
				if (talkedTo) {
					await host.prompt(EDITION, { text: "여기서 할게", model: MODEL }, [
						cli,
					]);
					await idle(EDITION);
				}
				return fauxAssistantMessage("만들었습니다.");
			});
			await ask("새 판 만들어 줘", continuation ?? (() => [cli]));
			await idle(SOURCE, EDITION);
			// the last of them arrives just after the new project's turn has ended
			await Bun.sleep(50);
			const error = (await host.state(SOURCE)).error as string;
			expect(error).toStartWith(NOT_GONE_ON);
			expect(error).toContain(why);
			expect(error).toContain("새 판을 열고 요청을 다시 보내 주세요.");
			// "이 프로젝트" would be read as the video the person is on
			expect(error).not.toContain("이 프로젝트");
		} finally {
			await close();
		}
	}
}, 30_000);

test("nothing is said there once the video's conversation asked for something else, or a person stopped", async () => {
	for (const then of [
		"asked again",
		"stopped there",
		"stopped here",
	] as const) {
		const { host, script, idle, ask, close } = await fixture();
		const reached = gate();
		const answer = gate();
		try {
			script(async (context) => {
				if (carriedOn(context)) {
					reached.open();
					await answer.opened;
					return failed();
				}
				if (said(context.messages.at(-1)).includes("고마워"))
					return fauxAssistantMessage("네.");
				if (context.messages.at(-1)?.role !== "toolResult")
					return makeEdition();
				if (then === "stopped here") {
					reached.open();
					await answer.opened;
				}
				return fauxAssistantMessage("만들었습니다.");
			});
			await ask("새 판 만들어 줘");
			await reached.opened;
			let stopping: Promise<unknown> | undefined;
			if (then === "asked again") {
				await idle(SOURCE);
				await ask("고마워");
				await idle(SOURCE);
			}
			if (then === "stopped there") stopping = host.cancel(EDITION);
			if (then === "stopped here") stopping = host.cancel(SOURCE);
			answer.open();
			await stopping;
			await idle(SOURCE, EDITION);
			await Bun.sleep(50);
			expect((await host.state(SOURCE)).error).toBeNull();
		} finally {
			answer.open();
			await close();
		}
	}
}, 30_000);
