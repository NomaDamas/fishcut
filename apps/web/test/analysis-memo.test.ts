import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	keepDraft,
	type MemoRequest,
	openingText,
	readMemo,
	saveMemo,
	unsavedMemo,
} from "../src/pages/projects/lib/analysis-memo.ts";
import { DiscoverError, discover } from "../src/pages/projects/lib/discover.ts";
import {
	readMemoDraft,
	writeMemoDraft,
} from "../src/pages/projects/lib/memo-drafts.ts";

const id = "instagram:SYNTHETIC01";
const path = `candidates/${encodeURIComponent(id)}`;
const source = {
	video_id: id,
	url: "https://www.instagram.com/reel/SYNTHETIC01/",
	title: "예시 릴스",
	channel: "@example_channel",
	role: "reference" as const,
	recorded_at: null,
};

/** A daemon that holds at most one candidate, and the requests it got. */
function daemonWith(notes: string | null, fail?: string) {
	const asked: [string, unknown][] = [];
	let stored = notes;
	const request = (async (route: string, body?: unknown) => {
		asked.push([route, body]);
		if (fail && route.endsWith(fail))
			throw new DiscoverError("저장 파일을 쓰지 못했습니다", 500);
		if (route === "saved")
			return {
				candidates: stored === null ? [] : [{ id, user_notes: stored }],
			};
		if (route === "import") {
			stored ??= "";
			return { candidate: { id, user_notes: stored } };
		}
		if (stored === null) throw new DiscoverError("Candidate not found", 404);
		if (route.endsWith("/save"))
			stored = (body as { user_notes: string }).user_notes;
		return { candidate: { id, user_notes: stored } };
	}) as MemoRequest;
	return { asked, request, routes: () => asked.map(([route]) => route) };
}

test("a link that is no candidate has no memo; a read that fails is not an empty memo", async () => {
	expect(await readMemo(id, false, daemonWith(null).request)).toBeNull();
	expect(await readMemo(id, false, daemonWith("").request)).toBe("");
	expect(await readMemo(id, false, daemonWith("첫 컷만").request)).toBe(
		"첫 컷만",
	);
	await expect(
		readMemo(id, false, daemonWith("첫 컷만", path).request),
	).rejects.toThrow("저장 파일을 쓰지 못했습니다");
});

test("the remote address reads the saved list and asks for no candidate", async () => {
	const daemon = daemonWith("첫 컷만");
	expect(await readMemo(id, true, daemon.request)).toBe("첫 컷만");
	expect(daemon.routes()).toEqual(["saved"]);
	expect(await readMemo(id, true, daemonWith(null).request)).toBeNull();
});

test("the first memo of a link imports it with the analysis' words, then saves it", async () => {
	const daemon = daemonWith(null);
	expect(
		await saveMemo({ id, source, text: "첫 컷만", base: "" }, daemon.request),
	).toEqual({ kind: "saved", notes: "첫 컷만" });
	expect(daemon.asked).toEqual([
		[path, undefined],
		[
			"import",
			{ url: source.url, title: "예시 릴스", creator: "@example_channel" },
		],
		[`${path}/save`, { user_notes: "첫 컷만" }],
	]);
});

test("a source without a title or channel names only its link", async () => {
	const daemon = daemonWith(null);
	await saveMemo(
		{
			id,
			source: { ...source, title: null, channel: "\u202E " },
			text: "a",
			base: "",
		},
		daemon.request,
	);
	expect(daemon.asked[1]).toEqual(["import", { url: source.url }]);
});

test("a candidate is saved without an import, and an emptied memo is saved as empty", async () => {
	const daemon = daemonWith("첫 컷만");
	expect(
		await saveMemo({ id, source, text: "", base: "첫 컷만" }, daemon.request),
	).toEqual({ kind: "saved", notes: "" });
	expect(daemon.routes()).toEqual([path, `${path}/save`]);
});

test("a memo another window wrote is not written over", async () => {
	const daemon = daemonWith("다른 창의 메모");
	expect(
		await saveMemo(
			{ id, source, text: "내 메모", base: "첫 컷만" },
			daemon.request,
		),
	).toEqual({ kind: "changed", stored: "다른 창의 메모" });
	expect(daemon.routes()).toEqual([path]);
	// the person saw it and chose their own words
	expect(
		await saveMemo(
			{ id, source, text: "내 메모", base: "다른 창의 메모" },
			daemon.request,
		),
	).toEqual({ kind: "saved", notes: "내 메모" });
});

test("nothing is written when the memo cannot be read before a save", async () => {
	const daemon = daemonWith("첫 컷만", path);
	await expect(
		saveMemo({ id, source, text: "새 글", base: "" }, daemon.request),
	).rejects.toThrow();
	expect(daemon.routes()).toEqual([path]);
});

const memory = new Map<string, string>();
const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
	memory.clear();
	Object.defineProperty(globalThis, "localStorage", {
		value: {
			getItem: (k: string) => memory.get(k) ?? null,
			setItem: (k: string, v: string) => void memory.set(k, v),
			removeItem: (k: string) => void memory.delete(k),
		},
		configurable: true,
	});
});
afterEach(() => {
	if (had) Object.defineProperty(globalThis, "localStorage", had);
	else Reflect.deleteProperty(globalThis, "localStorage");
});

test("there is something to save once the memo is read and the text differs from it", () => {
	expect(unsavedMemo(null, "첫 컷만")).toBe(false);
	expect(unsavedMemo("첫 컷만", "첫 컷만")).toBe(false);
	expect(unsavedMemo("", "")).toBe(false);
	expect(unsavedMemo("", "첫 컷만")).toBe(true);
	// emptying a memo is a change too
	expect(unsavedMemo("첫 컷만", "")).toBe(true);
});

test("a draft written elsewhere goes on here; one that says what is stored is dropped", () => {
	expect(openingText(id, "저장한 글")).toBe("저장한 글");
	// as 레퍼런스 찾기 keeps it, under the same candidate
	writeMemoDraft(id, "쓰다 만 글");
	expect(openingText(id, "저장한 글")).toBe("쓰다 만 글");
	writeMemoDraft(id, "");
	expect(openingText(id, "저장한 글")).toBe("");
	writeMemoDraft(id, "저장한 글");
	expect(openingText(id, "저장한 글")).toBe("저장한 글");
	expect(readMemoDraft(id)).toBeUndefined();
});

test("what is typed is kept as a draft while it is not what is stored", () => {
	keepDraft(id, "첫 컷", "");
	expect(readMemoDraft(id)).toBe("첫 컷");
	keepDraft(id, "", "");
	expect(readMemoDraft(id)).toBeUndefined();
});

const real = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = real;
});

test("a refusal carries its status", async () => {
	globalThis.fetch = (async () =>
		Response.json(
			{ ok: false, error: { code: "not_found", message: "no candidate" } },
			{ status: 404 },
		)) as unknown as typeof fetch;
	const error = await discover(
		"candidates/x",
		undefined,
		() => undefined,
	).catch((e) => e);
	expect(error).toBeInstanceOf(DiscoverError);
	expect((error as DiscoverError).status).toBe(404);
});
