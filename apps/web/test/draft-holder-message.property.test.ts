import { expect, spyOn, test } from "bun:test";
import { DocumentEditor } from "../src/features/edit/model/editor.ts";

// #1513, bc462cb3d. A busy draft must keep the daemon's holder and its retry instructions when a user edits or traverses history.
test("the editor preserves the specific process and recovery instruction for every draft-open refusal", async () => {
	for (const [name, advice] of [
		["CapCut", "Close the draft in CapCut and do it again"],
		["mdworker_shared", "Give Spotlight a moment and try again"],
		["CapCut Helper", "Close the draft in CapCut and do it again"],
	]) {
		for (const pid of [27, 512, 10003]) {
			const reason = `${name} (pid ${pid}) has the draft open. ${advice}.`;
			for (const action of ["apply", "undo", "redo"] as const) {
				const fetcher = spyOn(globalThis, "fetch").mockResolvedValueOnce(
					Response.json(
						{
							ok: false,
							error: {
								code: "draft_open",
								message: reason,
								retryable: true,
								next_command: null,
								next_argv: null,
							},
						},
						{ status: 409 },
					),
				);
				try {
					const editor = new DocumentEditor("fixture");
					if (action === "apply")
						await editor.apply(
							{
								type: "segment.move",
								params: { segment_id: "clip", at_us: 250_000 },
							},
							"옮기기",
						);
					else await editor[action]();
					expect(fetcher.mock.calls.map(([path]) => String(path))).toEqual([
						`/api/projects/fixture/${action}`,
					]);
					expect(editor.store.get().error).toBe(reason);
					expect(editor.store.get().draftChanged).toBe(false);
				} finally {
					fetcher.mockRestore();
				}
			}
		}
	}
});
