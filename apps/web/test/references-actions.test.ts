// A press of 레퍼런스 찾기 over time (#2660): the buttons stay taken until what the press changed is on screen.
import { afterAll, expect, test } from "bun:test";
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import {
	startSearch,
	unsaveCandidate,
} from "../src/pages/references/lib/requests.ts";
import { useActions } from "../src/pages/references/model/use-actions.ts";
import { useRead } from "../src/pages/references/model/use-read.ts";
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

const settle = () => Bun.sleep(20);
function held<T>() {
	let answer: (value: T) => void = () => {};
	const promise = new Promise<T>((resolve) => {
		answer = resolve;
	});
	return { promise, answer };
}

test("a bookmark press is over when 보관함 has been read again", async () => {
	globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
	const shelf = held<void>();
	let asked = 0;
	const page = runHook(() =>
		useActions({
			refresh: () => {
				asked++;
				return shelf.promise;
			},
			byId: new Map(),
			onShow: () => {},
			onWords: () => {},
			onAnalyse: () => undefined,
		}),
	);
	opened.push(page);
	page.now().keepRow({ id: "youtube:abcdefghijk" } as BrowseRow);
	await until(() => asked === 1, "보관함 asked");
	await settle();
	expect(page.now().busy).toBe(true);
	shelf.answer();
	await until(() => !page.now().busy, "the buttons are back");
});

test("a link 영상 분석 cannot take now says why, and a later press clears it", () => {
	let why: string | undefined = "앞선 링크를 여는 중입니다.";
	const page = runHook(() =>
		useActions({
			refresh: async () => {},
			byId: new Map(),
			onShow: () => {},
			onWords: () => {},
			onAnalyse: () => why,
		}),
	);
	opened.push(page);
	page.now().analyse("https://www.youtube.com/shorts/abcdefghijk");
	return until(() => page.now().failure === why, "told").then(async () => {
		why = undefined;
		page.now().analyse("https://www.youtube.com/shorts/abcdefghijk");
		await until(() => page.now().failure === "", "cleared");
	});
});

test("the line of a pasted link goes with its bookmark, and with a followed account", async () => {
	globalThis.fetch = (async () =>
		Response.json({
			candidate: { id: "youtube:abcdefghijk" },
			account: { platform: "youtube" },
			added: 0,
			existing: false,
		})) as unknown as typeof fetch;
	const page = runHook(() =>
		useActions({
			refresh: async () => {},
			byId: new Map(),
			onShow: () => {},
			onWords: () => {},
			onAnalyse: () => undefined,
		}),
	);
	opened.push(page);
	const paste = async () => {
		await page.now().send({
			kind: "video",
			url: "https://www.youtube.com/shorts/abcdefghijk",
		});
		await until(() => !!page.now().kept, "the line");
	};
	await paste();
	page.now().unsave("youtube:abcdefghijk", undefined);
	await until(() => !page.now().busy && !page.now().kept, "gone with it");
	await paste();
	await page.now().send({
		kind: "account",
		url: "https://www.youtube.com/@fixture_maker",
	});
	await until(() => !page.now().kept, "gone for the account");
});

test("a read that another one overtook ends with that one", async () => {
	const reads: ReturnType<typeof held<string>>[] = [];
	const page = runHook(() =>
		useRead(() => {
			const next = held<string>();
			reads.push(next);
			return next.promise;
		}),
	);
	opened.push(page);
	reads[0]?.answer("opened");
	await settle();
	let over = false;
	void page
		.now()
		.reload()
		.then(() => {
			over = true;
		});
	void page.now().reload();
	reads[1]?.answer("before the newest");
	await settle();
	expect(over).toBe(false);
	reads[2]?.answer("newest");
	await until(() => over, "the overtaken read ends");
	await settle();
	expect(page.now().data).toBe("newest");
});

test("a refusal the daemon words in English is told in Korean", async () => {
	for (const code of ["not_found", "bad_params"]) {
		globalThis.fetch = (async () =>
			Response.json(
				{ error: { code, message: "Candidate not found or expired" } },
				{ status: 400 },
			)) as unknown as typeof fetch;
		const told = await unsaveCandidate("youtube:abcdefghijk").catch(
			(error: Error) => error.message,
		);
		expect(told).toMatch(/[가-힣]/);
		expect(told).not.toContain("Candidate");
	}
});

test("a reason the daemon words in Korean is told as it is", async () => {
	// what a TikTok trends search of two words is refused with
	const reason =
		"TikTok 해시태그 한 개 또는 인기 태그를 둘러볼 *를 입력하세요.";
	globalThis.fetch = (async () =>
		Response.json(
			{ error: { code: "bad_params", message: reason } },
			{ status: 400 },
		)) as unknown as typeof fetch;
	await expect(
		startSearch({ query: "아침 루틴", platform: "tiktok", period: "month" }),
	).rejects.toThrow(reason);
});
