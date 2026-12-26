// A CapCut draft project refuses an edit when CapCut saved the draft after Fishcut last wrote it (409 draft_changed,
// #1376): the edit band says so and offers the way out, re-importing the draft into a new history. Other refusals
// show the table's Korean sentence (#1743), or the daemon's own when the table has none, without that offer.
import { afterEach, describe, expect, test } from "bun:test";
import { DocumentEditor } from "../src/features/edit/model/editor.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

/** A daemon that answers each path with the given status and body, and records what was asked. */
function daemonAnswers(answers: Record<string, [number, unknown]>): string[] {
	const asked: string[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const path = String(input);
		asked.push(path);
		const [status, body] = answers[path] ?? [404, { ok: false }];
		return new Response(JSON.stringify(body), { status });
	}) as typeof fetch;
	return asked;
}

const refusal = (code: string, message: string) => ({
	ok: false,
	error: {
		code,
		message,
		retryable: false,
		next_command: null,
		next_argv: null,
	},
});

describe("a draft CapCut changed: the band offers to re-import it", () => {
	test("draft_changed sets the offer; re-importing posts the route and clears the band", async () => {
		const asked = daemonAnswers({
			"/api/projects/p1/apply": [
				409,
				refusal("draft_changed", "x changed after Fishcut last wrote it"),
			],
			"/api/projects/p1/draft/reimport": [200, { ok: true, revision: 3 }],
		});
		const editor = new DocumentEditor("p1");
		await editor.apply({ type: "segment.move", params: {} }, "옮기기");
		expect(editor.store.get().draftChanged).toBe(true);
		expect(editor.store.get().error).toContain("초안을 다시 불러오면");
		await editor.reimportDraft();
		expect(asked).toContain("/api/projects/p1/draft/reimport");
		expect(editor.store.get().draftChanged).toBe(false);
		expect(editor.store.get().error).toBeNull();
	});

	test.each([
		"CapCut has the draft open (CapCut, pid 8). Close the draft in CapCut.",
		"only a macOS indexer (Spotlight) has the draft open; try again in a moment",
	])(
		"draft_open keeps the holder and its recovery instruction: %s",
		async (reason) => {
			daemonAnswers({
				"/api/projects/p1/undo": [409, refusal("draft_open", reason)],
			});
			const editor = new DocumentEditor("p1");
			await editor.undo();
			expect(editor.store.get().draftChanged).toBe(false);
			const said = editor.store.get().error ?? "";
			expect(said).toBe(reason);
			expect(said).not.toContain("draft_open");
		},
	);

	test("a refusal the table has no sentence for shows the daemon's own, still without its code", async () => {
		daemonAnswers({
			"/api/projects/p1/undo": [
				409,
				refusal("draft_refused", "stop right there"),
			],
		});
		const editor = new DocumentEditor("p1");
		await editor.undo();
		expect(editor.store.get().error).toBe("stop right there");
	});

	test("a rejected batch shows the first reason it names, without `batch_rejected:`", async () => {
		daemonAnswers({
			"/api/projects/p1/apply": [
				422,
				{
					ok: false,
					error: {
						code: "batch_rejected",
						message: "1 command refused",
						retryable: false,
						next_command: null,
						next_argv: null,
						details: [{ message: "the track is locked" }],
					},
				},
			],
		});
		const editor = new DocumentEditor("p1");
		await editor.apply({ type: "segment.move", params: {} }, "옮기기");
		expect(editor.store.get().error).toBe("the track is locked");
	});
});
