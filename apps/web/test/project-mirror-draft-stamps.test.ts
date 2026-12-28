// The editor drops every draft verdict when the draft may have changed without a new revision (#1534): a
// `draft_written` event (a waiting job's result writes the draft) and a new connection of the event stream (events
// may have been missed while it was down). These tests check that the mirror counts both, from a fake event stream.
import { afterEach, describe, expect, test } from "bun:test";
import { ProjectMirror } from "../src/entities/project/index.ts";

type Listener = (e: { data: string }) => void;

/** An EventSource that the test feeds by hand. */
class FakeEvents {
	static last: FakeEvents | undefined;
	readonly listeners = new Map<string, Listener[]>();
	onerror: (() => void) | null = null;
	constructor() {
		FakeEvents.last = this;
	}
	addEventListener(type: string, listener: Listener): void {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
	}
	close(): void {}
	emit(type: string, data: unknown = {}): void {
		for (const l of this.listeners.get(type) ?? [])
			l({ data: JSON.stringify(data) });
	}
	emitRaw(type: string, data: string): void {
		for (const l of this.listeners.get(type) ?? []) l({ data });
	}
}

const realEvents = globalThis.EventSource;
const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.EventSource = realEvents;
	globalThis.fetch = realFetch;
});

describe("the mirror counts what may make a draft verdict old (#1534)", () => {
	test("each draft_written and each connection of the stream (hello) is counted", () => {
		globalThis.EventSource = FakeEvents as unknown as typeof EventSource;
		// the refresh a hello starts: no daemon here, a failing answer is enough
		globalThis.fetch = (async () =>
			new Response("{}", { status: 503 })) as unknown as typeof fetch;
		const mirror = new ProjectMirror("p1");
		mirror.start();
		const events = FakeEvents.last as FakeEvents;
		expect(mirror.store.get()).toMatchObject({
			draftWrites: 0,
			connections: 0,
		});
		events.emit("hello");
		events.emit("draft_written", { warnings: [] });
		events.emit("draft_written", { warnings: ["w"] });
		expect(mirror.store.get()).toMatchObject({
			draftWrites: 2,
			connections: 1,
		});
		// the stream reconnects: a new hello
		events.emit("hello");
		expect(mirror.store.get().connections).toBe(2);
		mirror.stop();
	});

	test("a concurrent edit never publishes a document with a newer text table", async () => {
		let reads = 0;
		globalThis.fetch = (async (url) => {
			if (String(url).endsWith("/text-layout")) {
				return Response.json({
					revision: 2,
					table: { current: {} },
					fonts: [],
					families: [],
					library_families: [],
				});
			}
			reads++;
			return Response.json({
				project: { revision: reads },
				doc: { name: `edit ${reads}`, canvas: { fps: { num: 30, den: 1 } } },
			});
		}) as typeof fetch;
		const mirror = new ProjectMirror("p1");
		const published: unknown[] = [];
		mirror.store.subscribe(() => {
			const { status, summary, doc, table } = mirror.store.get();
			if (status === "ready")
				published.push([summary?.revision, doc?.name, table]);
		});
		await mirror.refresh();
		expect(reads).toBe(2);
		expect(published).toEqual([[2, "edit 2", { current: {} }]]);
	});

	test("closing discards the document and an in-flight read; a reopen starts a fresh stream", async () => {
		globalThis.EventSource = FakeEvents as unknown as typeof EventSource;
		const reply = (name: string) =>
			Response.json({
				project: { revision: 1 },
				doc: { name, canvas: { fps: { num: 30, den: 1 } } },
			});
		const pending = Promise.withResolvers<Response>();
		let read = 0;
		globalThis.fetch = (async (url) => {
			if (String(url).endsWith("/text-layout"))
				return Response.json({
					revision: 1,
					table: {},
					fonts: [],
					families: [],
					library_families: [],
				});
			read++;
			if (read === 2) return pending.promise;
			return reply(read === 1 ? "original" : "reopened");
		}) as typeof fetch;
		const mirror = new ProjectMirror("p1");
		mirror.start();
		await mirror.refresh();
		const first = FakeEvents.last;
		mirror.reopenIfClosed();
		expect(FakeEvents.last).toBe(first);
		const old = mirror.refresh();
		first?.emit("closed");
		expect(mirror.store.get().doc).toBeNull();
		const names: string[] = [];
		mirror.store.subscribe(() => {
			const doc = mirror.store.get().doc;
			if (doc) names.push(doc.name);
		});
		mirror.reopenIfClosed();
		expect(FakeEvents.last).not.toBe(first);
		pending.resolve(reply("stale"));
		await old;
		expect(names).toEqual(["reopened"]);
		mirror.stop();
	});

	test("a phone the Mac disconnected keeps the reason while its stream is refused, until it connects again", async () => {
		globalThis.EventSource = FakeEvents as unknown as typeof EventSource;
		const message = "이 휴대폰의 연결이 해제되었습니다.";
		let known = true;
		globalThis.fetch = (async (url) => {
			if (!known)
				return Response.json(
					{ ok: false, error: { code: "phone_access_required", message } },
					{ status: 401 },
				);
			return String(url).endsWith("/text-layout")
				? Response.json({
						revision: 1,
						table: {},
						fonts: [],
						families: [],
						library_families: [],
					})
				: Response.json({
						project: { revision: 1 },
						doc: { name: "video", canvas: { fps: { num: 30, den: 1 } } },
					});
		}) as typeof fetch;
		const mirror = new ProjectMirror("p1");
		mirror.start();
		const events = FakeEvents.last as FakeEvents;
		await mirror.refresh();
		expect(mirror.store.get().doc?.name).toBe("video");
		known = false;
		await mirror.refresh();
		expect(mirror.store.get()).toMatchObject({
			status: "error",
			doc: null,
			error: message,
		});
		// its stream is refused as well, at every try: that says no more than the reason above
		events.onerror?.();
		expect(mirror.store.get().error).toBe(message);
		known = true;
		mirror.recheck();
		await mirror.refresh();
		expect(mirror.store.get()).toMatchObject({ status: "ready", error: null });
		mirror.stop();
	});

	test("malformed events and stream errors become visible state", () => {
		globalThis.EventSource = FakeEvents as unknown as typeof EventSource;
		const mirror = new ProjectMirror("p1");
		mirror.start();
		const events = FakeEvents.last as FakeEvents;
		events.emitRaw("committed", "not json");
		expect(mirror.store.get().error).toContain("알림을 해석하지 못했습니다");
		events.onerror?.();
		expect(mirror.store.get().live).toBe(false);
		expect(mirror.store.get().error).toContain("연결이 끊겼습니다");
		mirror.stop();
	});
});
