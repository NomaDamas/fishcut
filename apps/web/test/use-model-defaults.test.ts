// The two defaults of the AI 작업실 as the settings of a phone change them (#2715): how a change ended is said also when the
// settings do not say it, and the last pick is the one that stays. The daemon is the test's own, and answers when the test
// says so.
import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import type { PiAgentCatalog } from "@fishcut/core/agent";
import { useModelDefaults } from "../src/pages/settings/model/use-model-defaults.ts";
import { daemon } from "../src/shared/api/index.ts";
import { runHook, until } from "./run-hook.ts";

const real = Object.getOwnPropertyDescriptor(globalThis, "window");
Object.defineProperty(globalThis, "window", {
	value: new EventTarget(),
	configurable: true,
});
const restores: (() => void)[] = [];
afterEach(() => {
	for (const restore of restores.splice(0)) restore();
});
afterAll(() => {
	if (real) Object.defineProperty(globalThis, "window", real);
	else Reflect.deleteProperty(globalThis, "window");
});

const FAST = "fixture/fast";
const catalog = (default_model: string | null) =>
	({
		models: [{ id: FAST, label: "Fast" }],
		model: FAST,
		default_model,
		available_thinking_levels: ["high"],
		default_thinking_level: null,
	}) as unknown as PiAgentCatalog;

/** The settings, open with what the daemon has, and what the phone was told. */
async function settings() {
	const answer = Promise.withResolvers<void>();
	const read = spyOn(daemon, "agentModels").mockImplementation((async () =>
		catalog(null)) as unknown as typeof daemon.agentModels);
	const write = spyOn(daemon, "setAgentDefaultModel").mockImplementation(((
		model: string | null,
	) =>
		answer.promise.then(() =>
			catalog(model),
		)) as unknown as typeof daemon.setAgentDefaultModel);
	const said: string[] = [];
	const { now, end } = runHook(() =>
		useModelDefaults({
			saved: (what) => void said.push(`saved ${what}`),
			lost: (why) => void said.push(`lost: ${why}`),
		}),
	);
	restores.push(
		end,
		() => read.mockRestore(),
		() => write.mockRestore(),
	);
	await until(() => now().catalog !== undefined, "the models");
	now().saveModel(FAST);
	await until(() => now().saving, "the change on its way");
	return { now, said, close: end, answer, read, write };
}

test("a change that failed is said in the settings while they are open, and by the phone once they are closed", async () => {
	const open = await settings();
	open.answer.reject(new Error("고르지 못했습니다"));
	await until(() => !open.now().saving, "the end of the change");
	expect(open.now().error).toBe("고르지 못했습니다");
	expect(open.said).toEqual([]);
	for (const restore of restores.splice(0)) restore();

	const closed = await settings();
	closed.close();
	closed.answer.reject(new Error("고르지 못했습니다"));
	await until(() => closed.said.length > 0, "the reason");
	expect(closed.said).toEqual(["lost: 고르지 못했습니다"]);
});

test("a change that was saved is said once, also after the settings are closed", async () => {
	const closed = await settings();
	closed.close();
	closed.answer.resolve();
	await until(() => closed.said.length > 0, "the word");
	expect(closed.said).toEqual(["saved model"]);
});

test("a change that failed after the settings were read again is said by the phone", async () => {
	const open = await settings();
	// the phone comes back to the page: the settings show what is read now, not what became of the change
	window.dispatchEvent(new Event("focus"));
	await until(() => open.read.mock.calls.length > 1, "the second read");
	open.answer.reject(new Error("고르지 못했습니다"));
	await until(() => !open.now().saving, "the end of the change");
	expect(open.said).toEqual(["lost: 고르지 못했습니다"]);
});

test("two changes go one after another, and the last pick stays", async () => {
	const open = await settings();
	open.now().saveModel("");
	await Bun.sleep(10);
	expect(open.write).toHaveBeenCalledTimes(1);
	open.answer.resolve();
	await until(() => !open.now().saving, "both changes");
	expect(open.write.mock.calls).toEqual([[FAST], [null]]);
	expect(open.now().preferred).toBe("");
	expect(open.said).toEqual(["saved model", "saved model"]);
});

test("a change that still waited for the one before it when the settings closed is said too", async () => {
	const closed = await settings();
	closed.now().saveModel("");
	closed.write.mockImplementationOnce(async () => {
		throw new Error("고르지 못했습니다");
	});
	closed.close();
	closed.answer.resolve();
	await until(() => closed.said.length > 1, "both words");
	expect(closed.said).toEqual(["saved model", "lost: 고르지 못했습니다"]);
});

test("a default that only the computer itself can use is not called lost on a phone (#2826)", async () => {
	const about = async (more: Partial<PiAgentCatalog>) => {
		const read = spyOn(daemon, "agentModels").mockImplementation((async () => ({
			...catalog("claude-code/opus"),
			...more,
		})) as unknown as typeof daemon.agentModels);
		const { now, end } = runHook(() => useModelDefaults());
		restores.push(end, () => read.mockRestore());
		await until(() => now().catalog !== undefined, "the models");
		const said = now().about;
		for (const restore of restores.splice(0)) restore();
		return said;
	};
	expect(await about({})).toEqual({
		text: "Claude는 Fishcut을 켠 컴퓨터에서만 쓸 수 있습니다. 여기서는 대화마다 다른 모델을 고르세요. 기본 모델을 바꾸면 그 컴퓨터에서도 바뀝니다.",
		warn: true,
	});
	// the computer itself is told the 권한 모드 too: a choice of Claude is gone there once it was disconnected
	expect(await about({ default_permission_mode: "default" })).toEqual({
		text: "저장한 모델을 사용할 수 없습니다. 다른 모델을 고르세요.",
		warn: true,
	});
});
