// What starting a project from a template card sends (glossary 템플릿 카드, #774): `frame.apply` with the card's frame
// and script style, so the document records both (doc.style). One list, so the start screen and the tests send the
// same command. Pure: it builds command JSON and touches no document.
import type { Json } from "../kernel/index.ts";
import type { Frame, Style } from "./catalog.ts";

export interface StartCommand {
	readonly type: string;
	readonly params: { readonly [key: string]: Json };
}

/** The history entry's name of a project's first edit, in the frame's name (shared by the cards and `create --frame`). */
export function startLabel(frame: Pick<Frame, "label">): string {
	return `${frame.label} 화면 틀로 시작`;
}

/** The one command that starts a project from a card, and the history entry's name. */
export function startCommands(
	frame: Frame,
	style: Style,
): { commands: StartCommand[]; label: string } {
	return {
		commands: [
			{ type: "frame.apply", params: { frame: frame.id, style: style.id } },
		],
		label: startLabel(frame),
	};
}
