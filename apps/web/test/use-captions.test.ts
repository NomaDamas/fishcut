// The captions of the picked video's post (#2865) over time: a project is edited in its own window while the card stands,
// so what the card says is asked for again and never waited for. The daemon is the test's own.
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
	knownCaptions,
	useCaptions,
} from "../src/pages/metrics/lib/captions.ts";
import { daemon } from "../src/shared/api/index.ts";
import { runHook, until } from "./run-hook.ts";

const real = Object.getOwnPropertyDescriptor(globalThis, "window");
const page = new EventTarget();
Object.defineProperty(globalThis, "window", {
	value: page,
	configurable: true,
});
afterAll(() => {
	if (real) Object.defineProperty(globalThis, "window", real);
	else Reflect.deleteProperty(globalThis, "window");
});

const said = (text: string) => ({
	lines: [{ start_seconds: 0, end_seconds: 9, text }],
	project_seconds: 9,
});
let answer: () => Promise<object>;
let asked: string[];
let restore: () => void;
beforeEach(() => {
	asked = [];
	const fake = spyOn(daemon, "postCaptions").mockImplementation((async (
		post: string,
	) => {
		asked.push(post);
		return { ok: true, post, ...(await answer()) };
	}) as never);
	restore = () => fake.mockRestore();
});
afterEach(() => restore());

/** The card of a post; each test has a post of its own, as the window remembers them all. */
function card(post: string) {
	let drawn = 0;
	const hook = runHook(() => {
		drawn++;
		return useCaptions(post);
	});
	return {
		...hook,
		text: () => hook.now()?.lines?.[0]?.text,
		drawn: () => drawn,
	};
}
const settled = () => Bun.sleep(5);

test("each pick asks again, and says what is known until the answer comes", async () => {
	const post = "youtube:pick";
	answer = async () => said("처음 자막");
	const first = card(post);
	expect(first.now()).toBeUndefined();
	await until(() => first.text() === "처음 자막", "the first answer");
	first.end();

	const late = Promise.withResolvers<object>();
	answer = () => late.promise;
	const again = card(post);
	await settled();
	expect(again.text()).toBe("처음 자막");
	late.resolve(said("고친 자막"));
	await until(() => again.text() === "고친 자막", "the new answer");
	expect(asked).toEqual([post, post]);
	again.end();
});

test("the window's focus asks again while the card stands, and not after it", async () => {
	const post = "youtube:focus";
	answer = async () => said("처음 자막");
	const one = card(post);
	await until(() => one.text() === "처음 자막", "the first answer");
	answer = async () => ({ none: "length_differs" });
	page.dispatchEvent(new Event("focus"));
	await until(() => one.now()?.lines === undefined, "the edited project");
	expect(asked.length).toBe(2);
	one.end();
	page.dispatchEvent(new Event("focus"));
	await settled();
	expect(asked.length).toBe(2);
});

test("a focus asks again while an answer is still out, and an older answer never takes the place of a newer one", async () => {
	for (const olderFirst of [true, false]) {
		const post = `youtube:out-${olderFirst}`;
		const answers = [
			Promise.withResolvers<object>(),
			Promise.withResolvers<object>(),
		] as const;
		answer = () => answers[asked.length - 1]?.promise ?? Promise.reject();
		const one = card(post);
		page.dispatchEvent(new Event("focus"));
		await settled();
		expect(asked).toEqual([post, post]);
		const [older, newer] = answers;
		if (olderFirst) {
			older.resolve(said("고치기 전 자막"));
			await until(() => one.text() === "고치기 전 자막", "the older answer");
		}
		newer.resolve(said("고친 자막"));
		await until(() => one.text() === "고친 자막", "the newer answer");
		older.resolve(said("고치기 전 자막"));
		await settled();
		expect(one.text()).toBe("고친 자막");
		expect(knownCaptions(post)?.lines?.[0]?.text).toBe("고친 자막");
		one.end();
		asked = [];
	}
});

test("the same answer draws nothing, and a failure leaves what is known", async () => {
	const post = "youtube:same";
	answer = async () => said("그대로인 자막");
	const one = card(post);
	await until(() => one.text() === "그대로인 자막", "the first answer");
	const drawn = one.drawn();
	page.dispatchEvent(new Event("focus"));
	await settled();
	answer = async () => {
		throw new Error("no answer");
	};
	page.dispatchEvent(new Event("focus"));
	await settled();
	expect(asked.length).toBe(3);
	expect(one.drawn()).toBe(drawn);
	expect(one.text()).toBe("그대로인 자막");
	expect(knownCaptions(post)?.lines?.[0]?.text).toBe("그대로인 자막");
	one.end();
});
