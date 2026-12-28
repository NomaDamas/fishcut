// 크게 보이기 in the inspector (#1672): the section shows for a picture or clip on a frame's screen track only, its
// switch sends the one command `segment.set_enlarged` (one history entry), and it shows the segment's mark. The
// condition is core's `enlargeProblem`; the commands are the ones the CLI sends. A static render runs no events, so the
// real Switch is wrapped to keep its props (the same way draft-free-values.test.tsx keeps the inputs').
import { describe, expect, mock, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "@fishcut/core/commands";
import { createDocument, type VideoDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CommandJson } from "../src/shared/api/index.ts";

const SWITCH = "../src/shared/ui/Switch.tsx";
const real = { ...(await import(SWITCH)) };
// biome-ignore lint/suspicious/noExplicitAny: the props of the wrapped switch are read loosely here
type Props = any;
const switches = new Map<string, Props>();
mock.module(SWITCH, () => ({
	...real,
	Switch: (p: Props) => {
		switches.set(p["data-testid"] ?? "", p);
		return createElement(real.Switch, p);
	},
}));

const { DocumentEditor, enlargedCommand, isMarkedEnlarged } = await import(
	"../src/features/edit/index.ts"
);
const { Selection } = await import("../src/features/select-segment/index.ts");
const { Playback } = await import("../src/features/playback/index.ts");
const { Inspector } = await import("../src/widgets/inspector/ui/Inspector.tsx");

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const SHA = "a".repeat(64);

function apply(doc: VideoDocument, commands: Command | Command[]) {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

const picture = (id: string) => ({
	id: `asset_${id}`,
	kind: "image",
	source: { root: "project", path: `media/${id}.png`, sha256: SHA },
	props: { width: 1080, height: 1470 },
});
const add = (id: string, track: string): Command => ({
	type: "segment.add",
	params: {
		track_id: track,
		id,
		at_us: 0,
		duration_us: 2_000_000,
		asset: picture(id),
	},
});

/** A letterbox project with a picture on its screen track and one on an overlay track. */
function letterbox(): VideoDocument {
	return apply(createDocument({ name: "enlarged" }), [
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{ type: "track.add", params: { id: "trk_over", type: "visual" } },
		add("seg_screen", "trk_screen"),
		add("seg_over", "trk_over"),
	]);
}

class Recorder extends DocumentEditor {
	readonly sent: CommandJson[][] = [];
	override apply(commands: CommandJson | CommandJson[]) {
		this.sent.push(Array.isArray(commands) ? commands : [commands]);
		return Promise.resolve(undefined);
	}
}

function render(doc: VideoDocument, segmentId: string) {
	switches.clear();
	const selection = new Selection();
	selection.select(segmentId);
	const editor = new Recorder("p1");
	const html = renderToStaticMarkup(
		<Inspector
			projectId="p1"
			doc={doc}
			selection={selection}
			playback={new Playback()}
			editor={editor}
		/>,
	);
	return { html, editor };
}

describe("크게 보이기 in the inspector (#1672)", () => {
	test("the command the switch sends is the one the CLI sends", () => {
		expect(enlargedCommand("seg_screen", true)).toEqual({
			type: "segment.set_enlarged",
			params: { segment_id: "seg_screen", enlarged: true },
		});
		expect(enlargedCommand("seg_screen", false).params).toMatchObject({
			enlarged: false,
		});
	});

	test("a picture on the screen track has the section; one on an overlay track, a title line and a frameless document do not", () => {
		const doc = apply(letterbox(), [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "첫 줄 말" },
						{ id: "l2", text: "둘째 줄 말" },
					],
				},
			},
			{
				type: "frame.set_title",
				params: { frame: "letterbox", lines: ["첫 줄", "둘째 줄"] },
			},
		]);
		const on = render(doc, "seg_screen");
		expect(on.html).toContain('data-testid="inspector-enlarged"');
		expect(switches.get("enlarged")).toBeDefined();
		for (const id of ["seg_over", "seg_title_1"]) {
			expect(doc.tracks.some((t) => t.segments.some((s) => s.id === id))).toBe(
				true,
			);
			expect(render(doc, id).html).not.toContain("inspector-enlarged");
		}
		const plain = apply(createDocument({ name: "plain" }), [
			{ type: "track.add", params: { id: "trk_x", type: "visual" } },
			add("seg_x", "trk_x"),
		]);
		expect(render(plain, "seg_x").html).not.toContain("inspector-enlarged");
	});

	test("the switch sends one set_enlarged and shows what the segment is", () => {
		const doc = letterbox();
		const off = render(doc, "seg_screen");
		const sw = switches.get("enlarged");
		expect(sw?.checked).toBe(false);
		sw?.onCheckedChange(true);
		expect(off.editor.sent).toEqual([[enlargedCommand("seg_screen", true)]]);

		const enlarged = apply(doc, enlargedCommand("seg_screen", true) as Command);
		const seg = enlarged.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === "seg_screen");
		expect(seg && isMarkedEnlarged(seg)).toBe(true);
		const on = render(enlarged, "seg_screen");
		const sw2 = switches.get("enlarged");
		expect(sw2?.checked).toBe(true);
		sw2?.onCheckedChange(false);
		expect(on.editor.sent).toEqual([[enlargedCommand("seg_screen", false)]]);
	});
});
