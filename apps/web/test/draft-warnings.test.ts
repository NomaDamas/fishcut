// A CapCut draft project's write can carry a warning (#1482): part of an edit is a value CapCut ignores, or an undo
// brought one back. The daemon says it on the project's `draft_written` event, whatever made the write (an edit, an
// undo, a drag, a job's result); the page's mirror keeps it for the edit band until a write without one.
import { afterEach, describe, expect, test } from "bun:test";
import { ProjectMirror } from "../src/entities/project/model/project-mirror.ts";

const realEventSource = globalThis.EventSource;
afterEach(() => {
	globalThis.EventSource = realEventSource;
});

/** An event stream the test sends events into. */
function fakeStream(): (type: string, data: unknown) => void {
	const listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
	globalThis.EventSource = class {
		onerror: (() => void) | null = null;
		addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
			listeners.set(type, [...(listeners.get(type) ?? []), fn]);
		}
		close() {}
	} as unknown as typeof EventSource;
	return (type, data) => {
		for (const fn of listeners.get(type) ?? [])
			fn({ data: JSON.stringify(data) } as MessageEvent<string>);
	};
}

describe("the edit band shows what a draft write warned about", () => {
	test("draft_written with warnings sets them; the next write without one clears them", () => {
		const send = fakeStream();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		const warning =
			"fishcut.json also changes: part of this edit is a Fishcut-only value that CapCut ignores (조각 s1 props.motion_blur)";
		send("draft_written", { reason: "commit", warnings: [warning] });
		expect(mirror.store.get().draftWarnings).toEqual([warning]);
		send("draft_written", { reason: "undo", warnings: [] });
		expect(mirror.store.get().draftWarnings).toEqual([]);
		mirror.stop();
	});
});

// c17b3f3d7: whichever path wrote a draft, the editor must display precisely the warnings from its latest write.
test("every write replaces the previous warning list, including repeated warnings and writes that clear it", () => {
	for (const reason of ["commit", "undo", "redo", "gesture", "job"]) {
		const send = fakeStream();
		const mirror = new ProjectMirror("p1");
		mirror.start();
		try {
			for (const previous of [[], ["old"], ["old", "also old"]])
				for (const next of [[], ["new"], ["a", "b"], ["a", "a"]]) {
					send("draft_written", { reason, warnings: previous });
					send("draft_written", { reason, warnings: next });
					expect(mirror.store.get().draftWarnings, reason).toEqual(next);
				}
		} finally {
			mirror.stop();
		}
	}
});
