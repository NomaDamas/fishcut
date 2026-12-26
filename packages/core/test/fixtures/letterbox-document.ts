// A letterbox document with a three-line script, shared by the template tests (data, checks) and the tests of the
// commands that templates drive (frame.apply, frame.set_title, subtitles.build, fitTitleSpans).
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../../commands/index.ts";
import {
	createDocument,
	type Segment,
	type VideoDocument,
} from "../../document/index.ts";
import { createDefaultKinds } from "../../kinds/index.ts";

export const kinds = createDefaultKinds();
export const runner = new CommandRunner(kinds, createDefaultCommands());

export function apply(
	doc: VideoDocument,
	commands: Command | Command[],
	actor: "ai" | "human" = "ai",
): VideoDocument {
	const r = runner.apply(doc, commands, { actor });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

export const seg = (doc: VideoDocument, id: string): Segment => {
	const s = doc.tracks.flatMap((t) => t.segments).find((x) => x.id === id);
	if (!s) throw new Error(`no segment ${id}`);
	return s;
};

export const SCRIPT = [
	{ id: "l1", text: "터미널 하나로 끝내는 영상 편집" },
	{ id: "l2", text: "명령 한 줄이면 자막과 음성이 같이 바뀜" },
	{ id: "l3", text: "대신 처음 한 번은 모델을 받아야 함" },
];

export function letterboxDoc(): VideoDocument {
	let doc = createDocument({ name: "dev-demo-test" });
	doc = apply(doc, [
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{ type: "script.set", params: { lines: SCRIPT } },
	]);
	return doc;
}
