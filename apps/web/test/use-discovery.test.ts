// The state of 레퍼런스 찾기 on a phone over time (#2717): answers that come late, get lost, or come from before a press. The
// daemon is the test's own, and holds back what the test tells it to.
import { afterAll, beforeEach, expect, test } from "bun:test";
import {
	readMemoDraft,
	savedMemoDraft,
} from "../src/pages/projects/lib/memo-drafts.ts";
import {
	candidateRequest,
	useDiscovery,
} from "../src/pages/projects/model/use-discovery.ts";
import { runHook, until } from "./run-hook.ts";

const OFFLINE = "Mac에 연결할 수 없습니다.";
const real = {
	fetch: globalThis.fetch,
	document: Object.getOwnPropertyDescriptor(globalThis, "document"),
	localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
};
const stored = new Map<string, string>();
const page = Object.assign(new EventTarget(), { hidden: false });
Object.defineProperty(globalThis, "document", {
	value: page,
	configurable: true,
});
Object.defineProperty(globalThis, "localStorage", {
	value: {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => stored.set(key, value),
		removeItem: (key: string) => stored.delete(key),
	},
	configurable: true,
});
/** The pages a test has open: they are gone before the next one, and before what they read is. */
const opened: { end(): void }[] = [];
const endAll = () => {
	for (const one of opened.splice(0)) one.end();
};
beforeEach(() => {
	endAll();
	stored.clear();
});
afterAll(() => {
	endAll();
	globalThis.fetch = real.fetch;
	for (const name of ["document", "localStorage"] as const) {
		const was = real[name];
		if (was) Object.defineProperty(globalThis, name, was);
		else Reflect.deleteProperty(globalThis, name);
	}
});

type Found = ReturnType<ReturnType<typeof useDiscovery>["temporary"]["at"]>;
type Candidate = NonNullable<Found>;
const candidate = (id: string, title: string) =>
	({
		id: `youtube:${id}`,
		url: `https://www.youtube.com/shorts/${id}`,
		title,
		user_notes: "",
		saved: false,
		updated_at: "2026-01-01T00:00:00.000Z",
	}) as unknown as Candidate;
const A = candidate("abcdefghijk", "아침 루틴");
const B = candidate("bcdefghijkl", "저녁 루틴");

/** The daemon: what it holds, what it was asked, and the requests it has not answered yet. */
function fakeDaemon() {
	const daemon = {
		candidates: [A, B],
		searches: [] as { id: string; query: string; status: string }[],
		asked: [] as { path: string; body: { user_notes?: string } | undefined }[],
		down: false,
		/** How long every answer takes. */
		slowMs: 0,
		/** Requests whose path has this wait for `release`. */
		hold: undefined as string | undefined,
		waiting: [] as (() => void)[],
		release() {
			daemon.hold = undefined;
			for (const go of daemon.waiting.splice(0)) go();
		},
	};
	const answer = (path: string, body: { user_notes?: string } | undefined) => {
		const [, id, action] =
			/^candidates\/([^/]+)\/(save|unsave)$/.exec(path) ?? [];
		if (id && action) {
			let changed: Candidate | undefined;
			daemon.candidates = daemon.candidates.map((c) => {
				if (c.id !== decodeURIComponent(id)) return c;
				changed = {
					...c,
					saved: action === "save",
					user_notes: body?.user_notes ?? c.user_notes,
				};
				return changed;
			});
			return { candidate: changed };
		}
		if (path === "search") {
			const search = {
				id: `s${daemon.searches.length}`,
				platform: "youtube",
				period: "all",
				provider: "youtube-data-api",
				status: "running",
				...(body as { query: string }),
			};
			daemon.searches = [search, ...daemon.searches];
			return { search };
		}
		if (path === "import") {
			const brought = candidate("cdefghijklm", "가져온 영상");
			daemon.candidates = [...daemon.candidates, brought];
			return { candidate: brought };
		}
		if (path === "searches") return { searches: daemon.searches };
		if (path === "providers") return { providers: [], store_error: null };
		if (path === "accounts") return { accounts: [] };
		return {
			candidates: daemon.candidates.filter(
				(c) => c.saved === (path === "saved"),
			),
		};
	};
	globalThis.fetch = (async (url: string, init?: { body?: string }) => {
		const path = url.replace("/api/discover/", "");
		const body = init?.body === undefined ? undefined : JSON.parse(init.body);
		daemon.asked.push({ path, body });
		if (daemon.down) throw new TypeError("Failed to fetch");
		// what it says is how things are as the request arrives
		const said = answer(path, body);
		if (daemon.hold && path.includes(daemon.hold))
			await new Promise<void>((go) => daemon.waiting.push(go));
		if (daemon.slowMs) await Bun.sleep(daemon.slowMs);
		return Response.json({ ok: true, ...said });
	}) as unknown as typeof fetch;
	return daemon;
}

/** A phone on the page, which reads by itself after a press or a long wait alone. */
function phone(restMs = 600_000) {
	const hook = runHook(() =>
		useDiscovery({ readOnly: false, offline: OFFLINE, restMs }),
	);
	opened.push(hook);
	const card = (id: string) => {
		const { temporary, saved } = hook.now();
		const found = [...temporary, ...saved].find((c) => c.id === id);
		if (!found) throw new Error(`no card ${id}`);
		return found;
	};
	return { now: hook.now, card };
}
const read = async (daemon: ReturnType<typeof fakeDaemon>) => {
	const view = phone();
	await until(() => !view.now().loading, "the lists are read");
	expect(daemon.waiting).toEqual([]);
	return view;
};
/** Lets every answer that is on its way come in. */
const settle = () => Bun.sleep(15);

test("an answer opens no sheet that was closed, and takes none that was opened since", async () => {
	const daemon = fakeDaemon();
	const { now, card } = await read(daemon);
	daemon.hold = "/save";
	now().choose(card(A.id));
	await settle();
	const saving = now().toggleSave(card(A.id));
	now().setSelected(null);
	await settle();
	daemon.release();
	expect(await saving).toBe("저장함");
	await settle();
	expect(now().selected).toBeNull();
	expect(now().saved.map((c) => c.id)).toEqual([A.id]);

	daemon.hold = "/unsave";
	now().choose(card(A.id));
	await settle();
	const letting = now().toggleSave(card(A.id));
	now().choose(card(B.id));
	await settle();
	now().writeNotes(card(B.id), "B의 메모");
	daemon.release();
	await letting;
	await settle();
	expect(now().selected?.id).toBe(B.id);
	expect(now().notes).toBe("B의 메모");
	expect(now().message).toBe("");

	// the link that was brought in the meantime is in the saved ones, and its sheet is not put over this one
	daemon.hold = "import";
	const bringing = now().importLink(false, "https://www.youtube.com/shorts/x");
	now().choose(card(A.id));
	daemon.release();
	expect(await bringing).toBe(true);
	await settle();
	expect(now().tab).toBe("saved");
	expect(now().selected?.id).toBe(A.id);
	now().setSelected(null);
	await settle();
	await now().importLink(false, "https://www.youtube.com/shorts/x");
	await settle();
	expect(now().selected?.title).toBe("가져온 영상");
});

test("what is typed in the memo while it is being saved stays, as a draft", async () => {
	const daemon = fakeDaemon();
	const { now, card } = await read(daemon);
	now().choose(card(A.id));
	await settle();
	now().writeNotes(card(A.id), "첫 컷");
	await settle();
	daemon.hold = "/save";
	const saving = now().saveMemo(card(A.id));
	now().writeNotes(card(A.id), "첫 컷이 빠르다");
	daemon.release();
	await saving;
	await settle();
	expect(now().selected).toMatchObject({ saved: true, user_notes: "첫 컷" });
	expect(now().notes).toBe("첫 컷이 빠르다");
	expect(now().memoUnsaved).toBe(true);
	expect(readMemoDraft(A.id)).toBe("첫 컷이 빠르다");
	await now().saveMemo(card(A.id));
	expect(readMemoDraft(A.id)).toBeUndefined();
	expect(daemon.candidates[0]?.user_notes).toBe("첫 컷이 빠르다");
});

test("a memo a take saved is there when the candidate is opened again, and no old list writes over it", async () => {
	const daemon = fakeDaemon();
	const { now, card } = await read(daemon);
	const old = card(A.id);
	now().choose(old);
	await settle();
	now().writeNotes(old, "첫 컷이 빠르다");
	await settle();
	// as `PhoneTakes` saves it
	const notes = now().unsavedNotes;
	await candidateRequest(old, "save", { user_notes: notes });
	savedMemoDraft(A.id, notes ?? "");
	// a card from before that save: the press says nothing of a memo that nobody wrote on
	now().setSelected(null);
	now().choose(old);
	await settle();
	expect(now().unsavedNotes).toBeUndefined();
	await now().toggleSave(old);
	expect(daemon.asked.findLast((ask) => ask.body)?.body).toEqual({});
	expect(daemon.candidates[0]?.user_notes).toBe("첫 컷이 빠르다");
	now().choose(card(A.id));
	await settle();
	expect(now().notes).toBe("첫 컷이 빠르다");
});

test("a press that did not get through takes its line back with the next read", async () => {
	const daemon = fakeDaemon();
	const { now, card } = await read(daemon);
	now().choose(card(A.id));
	await settle();
	daemon.down = true;
	expect(await now().toggleSave(card(A.id))).toBeNull();
	expect(now().error).toBe(OFFLINE);
	daemon.down = false;
	await until(() => now().error === null, "the line goes");
	// and the page is back to its long wait
	const reads = daemon.asked.length;
	await Bun.sleep(1800);
	expect(daemon.asked.length).toBe(reads);
});

test("lists that were not read are not empty: the page counts them once the Mac answers", async () => {
	const daemon = fakeDaemon();
	daemon.down = true;
	const { now } = phone();
	await until(() => !now().loading, "the first read fails");
	expect(now()).toMatchObject({ counted: false, error: OFFLINE });
	daemon.down = false;
	await until(() => now().counted, "the lists are read");
	expect(now()).toMatchObject({ error: null });
	expect(now().temporary).toHaveLength(2);
});

test("a read that was on its way when something was pressed changes nothing of it", async () => {
	const daemon = fakeDaemon();
	const { now } = await read(daemon);
	daemon.hold = "searches";
	page.dispatchEvent(new Event("visibilitychange"));
	await until(() => daemon.waiting.length === 1, "a read is on its way");
	daemon.hold = undefined;
	now().setQuery("새 검색");
	await settle();
	expect(await now().start("새 검색")).toBe(true);
	expect(now().search).toMatchObject({ query: "새 검색", status: "running" });
	daemon.release();
	await settle();
	expect(now().search).toMatchObject({ query: "새 검색", status: "running" });
});

test("a Mac that answers more slowly than the page asks is read all the same", async () => {
	const daemon = fakeDaemon();
	daemon.slowMs = 40;
	const { now } = phone(15);
	await until(() => !now().loading, "the lists are read");
	expect(
		now()
			.temporary.map((c) => c.id)
			.sort(),
	).toEqual([A.id, B.id]);
});

test("words typed before the lists are read stay in the field; an untouched field has the last search", async () => {
	const daemon = fakeDaemon();
	daemon.searches = [{ id: "s0", query: "지난 검색", status: "completed" }].map(
		(search) => ({ ...search, platform: "youtube", period: "month" }),
	);
	const untouched = await read(daemon);
	await until(() => untouched.now().query === "지난 검색", "it comes back");
	expect(untouched.now().period).toBe("month");

	daemon.hold = "searches";
	const { now } = phone();
	await until(() => daemon.waiting.length === 1, "the first read");
	now().setQuery("고양이 카페");
	daemon.release();
	await until(() => !now().loading, "the lists are read");
	await settle();
	expect(now().search?.query).toBe("지난 검색");
	expect(now().query).toBe("고양이 카페");
	expect(now().period).toBe("all");
});
