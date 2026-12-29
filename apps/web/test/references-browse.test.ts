// The list of 둘러보기 over time (#2660): 더 보기 and a read again on their way together, a read that fails, and a kept
// word another window takes away. The daemon is the test's own, and holds back what the test tells it to.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import type { BrowseFilter } from "../src/pages/references/lib/requests.ts";
import { useBrowse } from "../src/pages/references/model/use-browse.ts";
import { runHook, until } from "./run-hook.ts";

const real = {
	fetch: globalThis.fetch,
	document: Object.getOwnPropertyDescriptor(globalThis, "document"),
};
Object.defineProperty(globalThis, "document", {
	value: Object.assign(new EventTarget(), { hidden: false }),
	configurable: true,
});

/** The daemon's one list: what it holds, what it was asked, and the requests it has not answered yet. */
function fakeDaemon() {
	const daemon = {
		total: 80,
		/** How many of them are of the followed accounts and kept words. */
		first: 0,
		words: ["bean"],
		down: false,
		hold: false,
		asked: [] as URLSearchParams[],
		waiting: [] as ((ok?: boolean) => void)[],
		release(ok = true) {
			daemon.hold = false;
			for (const answer of daemon.waiting.splice(0)) answer(ok);
		},
	};
	const answerOf = (params: URLSearchParams, total: number) => {
		const word = params.get("word");
		if (word && !daemon.words.includes(word))
			return Response.json(
				{ error: { code: "bad_params", message: "no such saved word" } },
				{ status: 400 },
			);
		const offset = Number(params.get("offset"));
		const limit = Number(params.get("limit"));
		const rows = Array.from(
			{ length: Math.max(0, Math.min(limit, total - offset)) },
			(_, i) => ({ id: `youtube:${offset + i}` }),
		);
		const words = daemon.words.map((w) => ({ word: w, count: 1 }));
		return Response.json({
			rows,
			offset,
			limit,
			total,
			first: daemon.first,
			groups: { all: total, follow: total, words },
			platforms: [],
		});
	};
	globalThis.fetch = (async (input: string) => {
		const params = new URL(String(input), "http://127.0.0.1").searchParams;
		daemon.asked.push(params);
		const { total, down } = daemon;
		const make = (ok: boolean) =>
			ok
				? answerOf(params, total)
				: Response.json(
						{ error: { code: "internal", message: "boom" } },
						{ status: 500 },
					);
		if (!daemon.hold) return make(!down);
		return new Promise<Response>((resolve) =>
			daemon.waiting.push((ok = true) => resolve(make(ok))),
		);
	}) as unknown as typeof fetch;
	return daemon;
}

const opened: { end(): void }[] = [];
const endAll = () => {
	for (const one of opened.splice(0)) one.end();
};
beforeEach(endAll);
afterAll(() => {
	endAll();
	globalThis.fetch = real.fetch;
	if (real.document)
		Object.defineProperty(globalThis, "document", real.document);
	else Reflect.deleteProperty(globalThis, "document");
});

const FOLLOW: BrowseFilter = { group: "follow", sort: "newest" };

function open(first: BrowseFilter = FOLLOW, onWordGone = () => {}) {
	let choose: (next: BrowseFilter) => void = () => {};
	const page = runHook(() => {
		const [filter, setFilter] = useState(first);
		choose = setFilter;
		return useBrowse(filter, onWordGone);
	});
	opened.push(page);
	const rows = () => page.now().sections?.[0]?.rows.length;
	const more = () => {
		const section = page.now().sections?.[0];
		if (!section) throw new Error("nothing listed");
		return page.now().more(section.id);
	};
	return { ...page, rows, more, choose: (next: BrowseFilter) => choose(next) };
}
const settle = () => Bun.sleep(20);

test("a change made here while 더 보기 is on its way keeps both", async () => {
	const daemon = fakeDaemon();
	const list = open();
	await until(() => list.rows() === 18, "the first list");
	daemon.hold = true;
	void list.more();
	await until(() => daemon.waiting.length === 1, "더 보기 asked");
	daemon.total = 81;
	let read = false;
	void list
		.now()
		.reload()
		.then(() => {
			read = true;
		});
	await settle();
	daemon.release();
	await until(() => read, "read again");
	await until(() => list.now().sections?.[0]?.total === 81, "the change");
	expect(list.rows()).toBe(42);
	expect(list.now().adding).toBeNull();
});

test("더 보기 pressed while the list is read again keeps both", async () => {
	const daemon = fakeDaemon();
	const list = open();
	await until(() => list.rows() === 18, "the first list");
	daemon.total = 81;
	daemon.hold = true;
	void list.now().reload();
	await until(() => daemon.waiting.length === 1, "the read asked");
	daemon.hold = false;
	const added = list.more();
	await settle();
	daemon.release();
	await added;
	await until(() => list.now().sections?.[0]?.total === 81, "the change");
	await until(() => list.rows() === 42, "both");
});

test("the second part's 더 보기 keeps turning when the first part's has come", async () => {
	const daemon = fakeDaemon();
	daemon.first = 40;
	const list = open({ group: "all", sort: "newest" });
	await until(() => list.now().sections?.[1]?.rows.length === 12, "two parts");
	daemon.hold = true;
	void list.now().more("first");
	void list.now().more("rest");
	await until(() => daemon.waiting.length === 1, "the first part asked");
	daemon.waiting.shift()?.();
	await until(() => daemon.waiting.length === 1, "the second part asked");
	expect(list.now().adding).toBe("rest");
	daemon.release();
	await until(() => list.now().adding === null, "both are in");
});

test("another choice does not wait for 더 보기, and nothing is left waiting", async () => {
	const daemon = fakeDaemon();
	const list = open();
	await until(() => list.rows() === 18, "the first list");
	daemon.hold = true;
	void list.more();
	await until(() => daemon.waiting.length === 1, "더 보기 asked");
	let read = false;
	void list
		.now()
		.reload()
		.then(() => {
			read = true;
		});
	const late = daemon.waiting.splice(0);
	daemon.hold = false;
	list.choose({ group: "all", sort: "newest" });
	await until(
		() => list.now().sections?.[0]?.id === "first",
		"the other choice",
	);
	expect(list.now().adding).toBeNull();
	for (const answer of late) answer();
	await until(() => read, "the waiting read ends");
	await settle();
	expect(list.now().sections?.[0]?.id).toBe("first");
});

test("a failed 더 보기 leaves the cards, and one that works takes the line away", async () => {
	const daemon = fakeDaemon();
	const list = open();
	await until(() => list.rows() === 18, "the first list");
	daemon.down = true;
	await list.more();
	await settle();
	expect(list.rows()).toBe(18);
	expect(list.now().error).not.toBeNull();
	daemon.down = false;
	await list.more();
	await settle();
	expect(list.rows()).toBe(42);
	expect(list.now().error).toBeNull();
});

test("when the first read and a quiet one both fail, the reason is told", async () => {
	const daemon = fakeDaemon();
	daemon.hold = true;
	const list = open();
	await until(() => daemon.waiting.length === 1, "the first read");
	void list.now().reread();
	await settle();
	daemon.down = true;
	daemon.release(false);
	await settle();
	expect(list.now().error).not.toBeNull();
});

test("a quiet read that fails leaves a shown list alone", async () => {
	const daemon = fakeDaemon();
	const list = open();
	await until(() => list.rows() === 18, "the first list");
	daemon.down = true;
	await list.now().reread();
	await settle();
	expect(list.rows()).toBe(18);
	expect(list.now().error).toBeNull();
});

test("a kept word taken away elsewhere is told of, a daemon that is down is not", async () => {
	const daemon = fakeDaemon();
	let gone = 0;
	const list = open({ group: "word", word: "bean", sort: "newest" }, () => {
		gone++;
	});
	await until(() => list.rows() === 18, "the word's list");
	daemon.down = true;
	await list.now().reread();
	expect(gone).toBe(0);
	daemon.down = false;
	daemon.words = [];
	await list.now().reread();
	expect(gone).toBe(1);
});
