// A stopped write leaves the draft as it was before that write beside a CapCut draft project's draft, and Fishcut
// never deletes that folder (#1478, PR #1452). The daemon says so on the project's stream (`draft_leftover`, right
// after `hello` and after each `draft_written`, only for a draft project); the editor shows each path in its own band
// until the daemon stops reporting it (#1493). Paths plainly fake.
import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectMirror } from "../src/entities/project/model/project-mirror.ts";
import {
	DRAFT_LEFTOVER_TEXT,
	DraftLeftoverBand,
} from "../src/pages/editor/ui/DraftLeftoverBand.tsx";

const realEventSource = globalThis.EventSource;
const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.EventSource = realEventSource;
	globalThis.fetch = realFetch;
});

type Listener = (e: MessageEvent<string>) => void;
interface FakeStream {
	url: string;
	closed: boolean;
	listeners: Map<string, Listener[]>;
}

/** Event streams the test sends events into: every one the page opens, the last one first to send to. */
function fakeStreams(): {
	opened: FakeStream[];
	send: (type: string, data: unknown) => void;
} {
	const opened: FakeStream[] = [];
	globalThis.EventSource = class {
		onerror: (() => void) | null = null;
		readonly #s: FakeStream;
		constructor(url: string) {
			this.#s = { url, closed: false, listeners: new Map() };
			opened.push(this.#s);
		}
		addEventListener(type: string, fn: Listener) {
			const l = this.#s.listeners;
			l.set(type, [...(l.get(type) ?? []), fn]);
		}
		close() {
			this.#s.closed = true;
		}
	} as unknown as typeof EventSource;
	// hello makes the mirror read the document: nothing to read here
	globalThis.fetch = (async () =>
		new Response(JSON.stringify({ ok: false }), {
			status: 404,
		})) as unknown as typeof fetch;
	return {
		opened,
		send: (type, data) => {
			const s = opened.at(-1);
			for (const fn of s?.listeners.get(type) ?? [])
				fn({ data: JSON.stringify(data) } as MessageEvent<string>);
		},
	};
}

const DRAFT = "/fake/drafts/my-draft";
const FOLDER = "/fake/drafts/.my-draft.fishcut-old-99999-deadbeef";
const leftover = (folders: string[]) => ({
	draft: DRAFT,
	folders,
	message: "folders a stopped write left beside the draft",
});

/** What the editor shows for the mirror's state now ("" when no band). */
const band = (mirror: ProjectMirror) =>
	renderToStaticMarkup(
		createElement(DraftLeftoverBand, {
			leftover: mirror.store.get().draftLeftover,
			onRecheck: () => mirror.recheck(),
		}),
	);

describe("the editor shows the folders a stopped write left beside the draft (#1493)", () => {
	test("opening a draft project that has one: the band shows each path and that Fishcut does not delete it", () => {
		const { send } = fakeStreams();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		send("hello", { id: "p1", revision: 3 });
		send("draft_leftover", leftover([FOLDER]));
		expect(mirror.store.get().draftLeftover).toEqual({
			draft: DRAFT,
			folders: [FOLDER],
		});
		const html = band(mirror);
		expect(html).toContain('data-testid="draft-leftover"');
		expect(html).toContain(`data-path="${FOLDER}"`);
		expect(html).toContain(DRAFT_LEFTOVER_TEXT);
		expect(DRAFT_LEFTOVER_TEXT).toContain(
			"Fishcut은 이 폴더를 지우지 않습니다",
		);
		mirror.stop();
	});

	test("a write from the screen after which a folder is there: the band shows it from then on", () => {
		const { send } = fakeStreams();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		send("hello", { id: "p1", revision: 3 });
		expect(band(mirror)).toBe("");
		send("draft_written", { reason: "commit", warnings: [] });
		send("draft_leftover", leftover([FOLDER, `${FOLDER}2`]));
		const html = band(mirror);
		expect(html).toContain(`data-path="${FOLDER}"`);
		expect(html).toContain(`data-path="${FOLDER}2"`);
		mirror.stop();
	});

	test("no folder: nothing shows, and a band already shown goes away at the next write or the next opening of the stream", () => {
		const { send } = fakeStreams();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		send("hello", { id: "p1", revision: 3 });
		send("draft_written", { reason: "commit", warnings: [] });
		expect(mirror.store.get().draftLeftover).toBeNull();
		expect(band(mirror)).toBe("");
		// shown, then the person removed the folder: the next write comes without draft_leftover
		send("draft_leftover", leftover([FOLDER]));
		expect(band(mirror)).not.toBe("");
		send("draft_written", { reason: "commit", warnings: [] });
		expect(band(mirror)).toBe("");
		// shown, then the stream opens again (the daemon restarted, the page reconnected) without it
		send("draft_leftover", leftover([FOLDER]));
		send("hello", { id: "p1", revision: 4 });
		expect(band(mirror)).toBe("");
		mirror.stop();
	});

	// #1493 (f5f9e099d): a failed write has no draft_written event. Show exactly the daemon's current set.
	test("every path the daemon reports after an interrupted write is visible until the next successful write", () => {
		const { send } = fakeStreams();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		try {
			for (let mask = 1; mask < 8; mask++) {
				send("hello", { id: "p1", revision: 3 });
				const paths = [FOLDER, `${FOLDER}2`, `${FOLDER}3`];
				const present = paths.filter((_, i) => mask & (1 << i));
				send("draft_leftover", leftover(present));
				const html = band(mirror);
				for (const path of paths)
					expect(html.includes(`data-path="${path}"`)).toBe(
						present.includes(path),
					);
				send("draft_written", { reason: "commit", warnings: [] });
				expect(band(mirror)).toBe("");
			}
		} finally {
			mirror.stop();
		}
	});

	test("another project (not a draft project: its stream never carries draft_leftover) never shows the band", () => {
		const { send } = fakeStreams();
		const mirror = new ProjectMirror("p2");
		mirror.start();
		send("hello", { id: "p2", revision: 1 });
		send("committed", { revision: 2, changed_ids: [], reason: "apply" });
		send("updated", { revision: 2, changed_ids: [], gesture: null });
		expect(mirror.store.get().draftLeftover).toBeNull();
		expect(band(mirror)).toBe("");
		mirror.stop();
	});

	test("다시 확인 opens the project's stream again: the daemon's answer on opening decides whether the band stays", () => {
		const { opened, send } = fakeStreams();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		send("hello", { id: "p1", revision: 3 });
		send("draft_leftover", leftover([FOLDER]));
		mirror.recheck();
		expect(opened.length).toBe(2);
		expect(opened[0]?.closed).toBe(true);
		expect(opened[1]?.url).toBe(opened[0]?.url);
		// still there: the daemon sends it again right after hello
		send("hello", { id: "p1", revision: 3 });
		send("draft_leftover", leftover([FOLDER]));
		expect(band(mirror)).toContain(`data-path="${FOLDER}"`);
		// removed by the person: hello alone
		mirror.recheck();
		send("hello", { id: "p1", revision: 3 });
		expect(band(mirror)).toBe("");
		expect(opened.filter((s) => !s.closed).length).toBe(1);
		mirror.stop();
	});
});
