import { describe, expect, test } from "bun:test";
import {
	findFrame,
	findStyle,
	STYLES,
	startCommands,
	styleFrames,
} from "./index.ts";

describe("starting from a template card", () => {
	// 738b65f35 (#1680): the first history entry carries the selected frame's label for each compatible card.
	test("every card starts with its own frame and style and identifies its frame in history", () => {
		for (const style of STYLES) {
			for (const id of styleFrames(style)) {
				const frame = findFrame(id);
				if (!frame) throw new Error(`missing frame ${id}`);
				expect(startCommands(frame, style)).toEqual({
					label: `${frame.label} 화면 틀로 시작`,
					commands: [
						{ type: "frame.apply", params: { frame: id, style: style.id } },
					],
				});
			}
		}
	});
	test("one frame.apply with the card's frame and style", () => {
		const frame = findFrame("letterbox");
		const style = findStyle("post-story");
		if (!frame || !style) throw new Error("template data missing");
		const start = startCommands(frame, style);
		expect(start.commands).toEqual([
			{
				type: "frame.apply",
				params: { frame: "letterbox", style: "post-story" },
			},
		]);
		expect(start.label).toBe("레터박스 화면 틀로 시작");
	});
});
