// One conversation on a phone while requests are on their way (#2718): its own, whose photos and videos may take minutes,
// and another one's. The daemon is the test's own, and answers when the test says so.
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { PiAgentState } from "@fishcut/core/agent";
import { createElement, type ReactElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PhoneHome } from "../src/pages/projects/ui/PhoneHome.tsx";
import { daemon } from "../src/shared/api/index.ts";
import { useAgentActivity } from "../src/widgets/ai-dock/model/agent-activity.ts";
import { sendPrompt } from "../src/widgets/ai-dock/model/send-prompt.ts";
import {
	useConversation,
	useUpdateInput,
} from "../src/widgets/ai-dock/model/use-conversation.ts";
import { usePhoneAi } from "../src/widgets/ai-dock/model/use-phone-ai.ts";
import {
	type Inputs,
	inputKeyOf,
	startedKeyOf,
} from "../src/widgets/ai-dock/model/workspace-input.ts";
import { PhoneConversation } from "../src/widgets/ai-dock/ui/PhoneConversation.tsx";
import { runHook, until } from "./run-hook.ts";

const real = ["window", "document"].map(
	(name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);
const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
for (const [name] of real)
	Object.defineProperty(globalThis, name, { value: page, configurable: true });

const restores: (() => void)[] = [];
const endAll = () => {
	for (const restore of restores.splice(0)) restore();
};
afterEach(endAll);
afterAll(() => {
	for (const [name, was] of real)
		if (was) Object.defineProperty(globalThis, name, was);
		else Reflect.deleteProperty(globalThis, name);
});

const MODEL = "fixture/fast";
const talkOf = (
	id: string,
	over: Partial<PiAgentState> = {},
): PiAgentState => ({
	messages: [
		{ role: "user", text: `${id}에 한 말` },
		{ role: "assistant", text: `${id}의 답` },
	],
	running: false,
	conversation_id: id,
	models: [{ id: MODEL, label: "Fast" }],
	model: MODEL,
	error: null,
	...over,
});
const held = <T>() => Promise.withResolvers<T>();

/** The daemon: what each conversation is now, what it was asked, and the files and prompts it has not answered. */
let pi: ReturnType<typeof fakePi>;
function fakePi() {
	const state = {
		talks: new Map<string, PiAgentState>(),
		reads: [] as string[],
		asked: [] as string[],
		file: held<string>(),
		prompt: held<PiAgentState>(),
		/** Holds back the next read. */
		slow: undefined as Promise<PiAgentState> | undefined,
	};
	const name = (projectId?: string, conversation?: string) =>
		conversation ?? projectId ?? "";
	const read = (id: string) => state.talks.get(id) ?? talkOf(id);
	const stub = <K extends keyof typeof daemon>(
		key: K,
		answer: (typeof daemon)[K],
	) => {
		const spy = spyOn(daemon, key as never);
		spy.mockImplementation(answer as never);
		restores.push(() => spy.mockRestore());
	};
	stub("getAgent", (async (projectId?: string, conversation?: string) => {
		const id = name(projectId, conversation);
		state.reads.push(id);
		const { slow } = state;
		state.slow = undefined;
		return { ok: true, agent: slow ? await slow : read(id) };
	}) as typeof daemon.getAgent);
	stub("agentModels", (async () => {
		state.reads.push("models");
		return { models: [{ id: MODEL, label: "Fast" }], model: MODEL };
	}) as unknown as typeof daemon.agentModels);
	stub("sendRequestFile", () => state.file.promise);
	stub("promptAgent", (async (
		projectId: string | undefined,
		text: string,
		_model: unknown,
		conversation: string | undefined,
	) => {
		state.asked.push(`${name(projectId, conversation)}: ${text}`);
		return { ok: true, agent: await state.prompt.promise };
	}) as typeof daemon.promptAgent);
	stub("cancelAgent", (async (projectId?: string, conversation?: string) => {
		const id = name(projectId, conversation);
		state.asked.push(`stop ${id}`);
		state.talks.set(id, talkOf(id));
		return { ok: true, agent: read(id) };
	}) as typeof daemon.cancelAgent);
	return state;
}
beforeEach(() => {
	pi = fakePi();
});

/** A phone: the inputs and the claims are the app's, the conversation is of the page the person is on. */
function phone(first?: string) {
	const made: string[] = [];
	const onCreated = (id: string) => void made.push(id);
	const app = runHook(() => {
		const [inputs, setInputs] = useState<Inputs>(new Map());
		const [conversationId, go] = useState(first);
		const activity = useAgentActivity();
		const updateInput = useUpdateInput(setInputs);
		const talk = useConversation({
			projectId: undefined,
			conversationId,
			inputKey: conversationId ? startedKeyOf(conversationId) : "phone-home",
			startsVideo: true,
			workspacePhone: false,
			inputs,
			setInputs,
			activity,
			onCreated,
		});
		return { talk, go, activity, updateInput };
	}, setTimeout);
	restores.push(app.end);
	return {
		app: app.now,
		made,
		talk: () => app.now().talk,
		/** The words and one long video go to this new video, as the home sends them. */
		send(conversation: string) {
			const { activity, updateInput } = app.now();
			const went = sendPrompt({
				projectId: undefined,
				conversation,
				inputKey: startedKeyOf(conversation),
				updateInput,
				text: "이 영상으로",
				files: [{ file: new File(["x"], "long.mov", { type: "video/mp4" }) }],
				model: undefined,
				thinkingLevel: undefined,
				activity,
			});
			expect(went).toBe(true);
		},
		async open(conversation: string | undefined) {
			app.now().go(conversation);
			await until(
				() => app.now().talk.agent?.conversation_id === conversation,
				`the conversation ${conversation}`,
			);
		},
	};
}

test("while the files of one new video go, another is read, stopped and carried on; only its prompt waits, and says for what", async () => {
	const { talk, send, open, made } = phone();
	pi.talks.set("second", talkOf("second", { running: true }));
	send("first");
	await open("second");
	expect(talk()).toMatchObject({
		running: true,
		pending: true,
		sending: false,
		filesAhead: true,
	});
	await talk().cancel();
	expect(pi.asked).toEqual(["stop second"]);
	await until(() => !talk().running, "the stop");

	talk().patchInput({ draft: "그다음 말" });
	await until(() => talk().input.draft !== "", "the words");
	expect(talk().modelId).toBe(MODEL);
	expect(talk().send()).toBe(false);
	expect(talk().input).toMatchObject({ draft: "그다음 말" });
	expect(made).toEqual([]);

	// Pi had made its project meanwhile: the page goes on to it
	pi.talks.set("second", talkOf("second", { created_project_id: "made" }));
	page.dispatchEvent(new Event("focus"));
	await until(() => made.length > 0, "the project");
	expect(made).toEqual(["made"]);
	expect(talk().pending).toBe(true);

	pi.file.resolve("asset_a");
	await until(() => pi.asked.length === 2, "the words of the first");
	expect(pi.asked[1]).toBe(
		"first: 이 영상으로\n첨부: long.mov (에셋 ID: asset_a)",
	);
	expect(talk().filesAhead).toBe(false);
	pi.prompt.resolve(talkOf("first", { running: true }));
	await until(() => !talk().pending, "the end of the send");
});

test("what the daemon answers one conversation is not shown in another", async () => {
	const { talk, send, open } = phone();
	send("first");
	await open("second");
	pi.file.resolve("asset_a");
	await until(() => pi.asked.length === 1, "the words of the first");
	const next = held<PiAgentState>();
	pi.slow = next.promise;
	pi.prompt.resolve(talkOf("first", { running: true }));
	await until(() => !talk().pending, "the end of the send");
	expect(talk().agent?.conversation_id).toBe("second");
	next.resolve(talkOf("second"));
});

test("a conversation shows what was said while its own files go, and its words stay on their way", async () => {
	const { talk, send, open } = phone();
	send("first");
	await open("first");
	expect(talk()).toMatchObject({
		sending: true,
		filesAhead: false,
		agent: { messages: talkOf("first").messages },
		input: { draft: "", sent: "이 영상으로" },
	});
	const reads = () => pi.reads.filter((id) => id === "first").length;
	const look = async () => {
		page.dispatchEvent(new Event("focus"));
		await Bun.sleep(20);
		return reads();
	};
	const before = reads();
	expect(await look()).toBe(before + 1);
	expect(talk().input.sent).toBe("이 영상으로");

	// the daemon has them all, and the words: nothing is read until it has answered
	pi.file.resolve("asset_a");
	await until(() => pi.asked.length === 1, "the words");
	await Bun.sleep(5);
	const asked = reads();
	expect(await look()).toBe(asked);
	pi.talks.set("first", talkOf("first", { running: true }));
	pi.prompt.resolve(talkOf("first", { running: true }));
	await until(() => talk().running, "Pi's work");
	expect(talk()).toMatchObject({ sending: false, pending: false });
	expect(reads()).toBeGreaterThan(asked);
});

test("a screen has what the daemon answered at once, and nothing older comes over it", async () => {
	const { app, talk, send, open } = phone();
	send("first");
	await open("first");
	// one read of the time when the files went answers in the moment the daemon has taken the words, the next one not yet
	const old = held<PiAgentState>();
	const next = held<PiAgentState>();
	pi.slow = old.promise;
	page.dispatchEvent(new Event("focus"));
	await until(() => pi.slow === undefined, "the read");
	pi.slow = next.promise;
	const { holds } = app().activity;
	const works = talkOf("first", {
		running: true,
		messages: [{ role: "user", text: "이 영상으로" }],
	});
	pi.file.resolve("asset_a");
	pi.prompt.resolve(works);
	while (holds(startedKeyOf("first"))) await Promise.resolve();
	old.resolve(talkOf("first", { error: "앞의 응답이 끊겼습니다" }));
	await until(() => !talk().sending, "the end of the send");
	expect(talk().agent).toBe(works);
	expect(talk().input).toMatchObject({ draft: "", sent: "이 영상으로" });
	next.resolve(works);
});

test("the home has its models while the files of a new video go", async () => {
	const { app, talk, send, open } = phone("first");
	await open("first");
	send("first");
	await until(() => talk().sending, "the send");
	app().go(undefined);
	await until(
		() => talk().agent === undefined && talk().modelId === MODEL,
		"the models",
	);
	expect(talk()).toMatchObject({ sending: false, filesAhead: true });
});

test("the screens say what a prompt waits for, and show no send that is not theirs", async () => {
	const words = (page: ReactElement) => {
		const html = renderToStaticMarkup(page);
		return { html, text: html.replace(/<[^>]*>/g, "") };
	};
	const { talk, send, open } = phone();
	const conversation = (id: string) =>
		words(
			createElement(PhoneConversation, {
				talk: talk(),
				projectId: undefined,
				conversationId: id,
				question: "어떤 영상을 만들까요?",
			}),
		);
	const WAITS =
		"다른 새 영상에 첨부를 보내는 중입니다. 끝나면 보낼 수 있습니다.";
	send("first");
	await open("second");
	const beside = conversation("second");
	expect(beside.text).toContain(WAITS);
	expect(beside.text).toContain("second의 답");
	expect(beside.html).not.toContain("전송 중");
	await open("first");
	const own = conversation("first");
	expect(own.text).not.toContain(WAITS);
	expect(own.text).toContain("첨부 보내는 중");
	expect(own.html).toContain('aria-label="중지"');

	const ai = runHook(() => usePhoneAi({ allowed: true, lists: false }));
	restores.push(ai.end);
	const home = (target?: string) =>
		words(
			createElement(PhoneHome, {
				ai: { ...ai.now(), target },
				list: { rows: [], error: null, read: async () => {} },
				videos: [],
				started: [],
				startsVideo: true,
				locked: null,
				enter: undefined,
				onVideos: () => {},
				onFind: () => {},
				onOpen: () => {},
				onVideo: () => {},
			}),
		);
	expect(home().text).not.toContain("끝나면 보낼 수 있습니다");
	const { activity, setInputs } = ai.now();
	const file = new File(["x"], "long.mov");
	const going = { draft: "", sent: "말", sentFiles: [{ file }] };
	activity.begin(undefined, startedKeyOf("first"));
	activity.begin("gone", "gone");
	setInputs(
		new Map([
			[startedKeyOf("first"), going],
			["gone", going],
		]),
	);
	await until(() => ai.now().activity.busy("gone"), "the claims");
	/** The line with these words, and whether it turns an icon. */
	const line = (html: string, why: string) => {
		const [found] =
			html.match(new RegExp(`<p [^>]*>(?:(?!</p>).)*${why}`)) ?? [];
		return found && { turns: found.includes("<svg") };
	};
	expect(
		line(home().html, "앞의 새 영상에 첨부를 보내는 중입니다. 끝나면 보낼 수"),
	).toEqual({ turns: true });
	expect(home().html).not.toContain("전송 중");
	// a line that waits for the person does not turn, whatever goes on
	expect(
		line(home("gone").html, "고른 영상이 목록에 없습니다. 시킬 곳을 다시"),
	).toEqual({ turns: false });
});

test("one request at a time for a video, or for all that have none yet; a stop goes beside another's", () => {
	const { now, end } = runHook(useAgentActivity);
	restores.push(end);
	const { begin, holds } = now();
	const [first, second] = [startedKeyOf("first"), startedKeyOf("second")];
	expect(begin(undefined, first)).toBe(true);
	expect(begin(undefined, first)).toBe(false);
	expect(begin(undefined, first, "stop")).toBe(false);
	expect(begin(undefined, second)).toBe(false);
	expect(begin("video", "video")).toBe(true);
	expect(begin("video", inputKeyOf("video", "talk"))).toBe(false);
	expect(begin(undefined, second, "stop")).toBe(true);
	now().end(first);
	expect(begin(undefined, first)).toBe(false);
	now().end(second);
	expect(begin(undefined, first)).toBe(true);
	expect([first, second, "video"].map(holds)).toEqual([true, false, true]);
});
