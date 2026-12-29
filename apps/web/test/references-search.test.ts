// A word's search over time (#2660): pressed again, what was found stays until the daemon takes the new search.
import { afterAll, expect, test } from "bun:test";
import { useWordSearch } from "../src/pages/references/model/use-search.ts";
import { runHook, until } from "./run-hook.ts";

const real = {
	fetch: globalThis.fetch,
	document: Object.getOwnPropertyDescriptor(globalThis, "document"),
};
Object.defineProperty(globalThis, "document", {
	value: Object.assign(new EventTarget(), { hidden: false }),
	configurable: true,
});
const opened: { end(): void }[] = [];
afterAll(() => {
	for (const one of opened.splice(0)) one.end();
	globalThis.fetch = real.fetch;
	if (real.document)
		Object.defineProperty(globalThis, "document", real.document);
	else Reflect.deleteProperty(globalThis, "document");
});

/** A daemon that takes a search or refuses it, when the test lets it answer. */
function daemon() {
	const state = { refuses: "", posts: 0, answer: () => {}, holds: false };
	globalThis.fetch = (async (input: string, init?: RequestInit) => {
		const path = new URL(String(input), "http://127.0.0.1").pathname;
		if (init?.method === "POST" && path.endsWith("/search")) {
			state.posts++;
			if (state.holds)
				await new Promise<void>((resolve) => {
					state.answer = resolve;
				});
			return state.refuses
				? Response.json(
						{ error: { code: "test", message: state.refuses } },
						{ status: 429 },
					)
				: Response.json({
						search: { id: `s${state.posts}`, status: "running", error: null },
					});
		}
		if (path.endsWith("/searches")) return Response.json({ searches: [] });
		if (path.includes("/searches/"))
			return Response.json({
				search: { id: path.split("/").at(-1), status: "completed" },
			});
		return Response.json({ candidates: [{ id: "youtube:abcdefghijk" }] });
	}) as unknown as typeof fetch;
	return state;
}

async function searched() {
	const state = daemon();
	const page = runHook(() => useWordSearch());
	opened.push(page);
	page.now().begin("말");
	await page.now().run("youtube", "말", "month");
	const run = () => page.now().runs.youtube;
	return { state, page, run };
}

test("a search that is refused leaves what was found, its period and itself", async () => {
	const { state, page, run } = await searched();
	await until(() => run()?.done === true, "found");
	state.refuses = "5초 뒤에 다시 검색할 수 있습니다";
	state.holds = true;
	const again = page.now().run("youtube", "말", "quarter");
	await until(() => run()?.asking === true, "asked");
	expect(run()?.candidates).toHaveLength(1);
	expect(run()?.period).toBe("month");
	// one press is one search: the daemon counts each against the day
	await page.now().run("youtube", "말", "quarter");
	expect(state.posts).toBe(2);
	state.answer();
	await again;
	await until(() => run()?.asking === false, "answered");
	expect(run()?.candidates).toHaveLength(1);
	expect(run()?.period).toBe("month");
	expect(run()?.search?.id).toBe("s1");
	expect(run()?.done).toBe(true);
	expect(run()?.error).toContain("5초 뒤");
});

test("a search that is taken replaces what was found", async () => {
	const { state, page, run } = await searched();
	await until(() => run()?.done === true, "found");
	state.holds = true;
	const again = page.now().run("youtube", "말", "quarter");
	await until(() => run()?.asking === true, "asked");
	state.answer();
	await again;
	await until(() => run()?.period === "quarter", "taken");
	expect(run()?.search?.id).toBe("s2");
	expect(run()?.asking).toBe(false);
	expect(run()?.error).toBeNull();
	await until(() => run()?.done === true, "read");
});

test("a first search that is refused can be pressed again", async () => {
	const state = daemon();
	state.refuses = "시험 거절";
	const page = runHook(() => useWordSearch());
	opened.push(page);
	page.now().begin("말");
	await page.now().run("youtube", "말", "month");
	const run = () => page.now().runs.youtube;
	await until(() => run()?.done === true, "refused");
	expect(run()?.search).toBeNull();
	expect(run()?.error).toBe("시험 거절");
	state.refuses = "";
	await page.now().run("youtube", "말", "month");
	await until(() => run()?.search?.id === "s2", "taken");
	expect(run()?.error).toBeNull();
});
