// Which conversation a finished turn's new project belongs to (#2725): 지표's picked videos and 레퍼런스 찾기's attached
// posts each hand on their own, also when no panel was on them.
import { expect, test } from "bun:test";
import { madeProject } from "../src/app/turn-handoff.ts";
import {
	attachedKeyOf,
	type Inputs,
	isAttachedKey,
	isPickedKey,
	pickedKeyOf,
} from "../src/widgets/ai-dock/model/workspace-input.ts";

const inputs: Inputs = new Map([
	[
		attachedKeyOf("reddit:abc"),
		{ draft: "", workspaceConversation: "attached" },
	],
	[pickedKeyOf("youtube:abc"), { draft: "", workspaceConversation: "picked" }],
]);
const made = { created_project_id: "new-video" } as never;
const turn = { projectId: undefined, conversationId: "attached" };

test("an attached post's conversation that made a project is handed on", () => {
	expect(madeProject(turn, made, inputs, isAttachedKey)).toEqual({
		key: attachedKeyOf("reddit:abc"),
		project: "new-video",
	});
	expect(madeProject(turn, made, inputs, isPickedKey)).toBeUndefined();
});

test("a turn that made nothing, or one of a project, hands nothing on", () => {
	expect(madeProject(turn, {} as never, inputs, isAttachedKey)).toBeUndefined();
	expect(madeProject(turn, undefined, inputs, isAttachedKey)).toBeUndefined();
	expect(
		madeProject({ ...turn, projectId: "other" }, made, inputs, isAttachedKey),
	).toBeUndefined();
});
