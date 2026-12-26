// Where a reading may be set from (#2170 follow-up): the remote address cannot write 내 읽기 사전, so it offers only
// "이 영상에만"; the Mac offers both and starts on the layer the word is read from.
import { expect, test } from "bun:test";
import { readingScopes } from "../src/entities/reading/model/readings.ts";

test("on the Mac both scopes are offered, starting on this video unless the word is read from 내 읽기 사전", () => {
	expect(
		readingScopes({ remote: false, canProject: true, layer: "dictionary" }),
	).toEqual({ scopes: ["project", "user"], initial: "project" });
	expect(
		readingScopes({ remote: false, canProject: true, layer: "project" }),
	).toEqual({ scopes: ["project", "user"], initial: "project" });
	expect(
		readingScopes({ remote: false, canProject: true, layer: "user" }),
	).toEqual({ scopes: ["project", "user"], initial: "user" });
});

test("on the remote address only this video is offered, also for a word 내 읽기 사전 reads", () => {
	for (const layer of ["dictionary", "project", "user", undefined] as const)
		expect(readingScopes({ remote: true, canProject: true, layer })).toEqual({
			scopes: ["project"],
			initial: "project",
		});
});

test("without a document command only the dictionary is offered", () => {
	expect(
		readingScopes({ remote: false, canProject: false, layer: undefined }),
	).toEqual({ scopes: ["user"], initial: "user" });
});
