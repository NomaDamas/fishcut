// A control whose value the person picks freely (a slider row, a number field, a colour) is only dimmed when the
// daemon refuses the one case it asks: dimming is a sign, not a gate (#1534, review B1). Each is rendered with
// verdicts that refuse every case, and its handlers must still send: the editor's exact-batch hold-back is the only
// gate, and this test's editor has none. The slider and field handlers are caught by wrapping the real RangeInput
// and NumberInput (a static render runs no events).
import { describe, expect, mock, test } from "bun:test";
import type { VideoDocument } from "@fishcut/core/document";
import { animationPresets } from "@fishcut/core/kinds";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DocumentEditor as Editor } from "../src/features/edit/index.ts";
import type { CommandJson, DraftJudgeAnswer } from "../src/shared/api/index.ts";
import { fixtureDocument } from "./fixture-project.ts";

const INPUTS = "../src/widgets/inspector/ui/inputs.tsx";
const real = { ...(await import(INPUTS)) };
// biome-ignore lint/suspicious/noExplicitAny: the props of the wrapped inputs are read loosely here
type Props = any;
const ranges = new Map<string, Props>();
const numbers = new Map<string, Props>();
// the real inputs render; only their props are kept (other test files see the same inputs)
mock.module(INPUTS, () => ({
	...real,
	RangeInput: (p: Props) => {
		ranges.set(p.name, p);
		return createElement(real.RangeInput, p);
	},
	NumberInput: (p: Props) => {
		numbers.set(p.name, p);
		return createElement(real.NumberInput, p);
	},
}));

const { DocumentEditor, DraftChecksProvider, DraftVerdicts } = await import(
	"../src/features/edit/index.ts"
);
const { Selection } = await import("../src/features/select-segment/index.ts");
const { Playback } = await import("../src/features/playback/index.ts");
const { Inspector } = await import("../src/widgets/inspector/ui/Inspector.tsx");
const { BasicLook, MaskLook } = await import(
	"../src/widgets/inspector/ui/PictureLook.tsx"
);
const { TextFields } = await import(
	"../src/widgets/inspector/ui/TextFields.tsx"
);
const { SpeedTab } = await import("../src/widgets/inspector/ui/SpeedTab.tsx");
const { AnimationPanel } = await import(
	"../src/widgets/inspector/ui/AnimationPanel.tsx"
);
const { ColorPicker } = await import(
	"../src/widgets/inspector/ui/ColorPicker.tsx"
);

/** Verdicts that answer "refused" for every case, whatever it is. */
async function refuseAll() {
	const judge = async (
		_id: string,
		cases: { [key: string]: CommandJson[] },
	): Promise<DraftJudgeAnswer> => ({
		revision: 1,
		verdicts: Object.fromEntries(
			Object.keys(cases).map((k) => [
				k,
				{
					refused: {
						code: "draft_unsupported",
						message: "refused by the stub",
					},
					warnings: [],
				},
			]),
		),
	});
	const probe = new DraftVerdicts("p1", { debounceMs: 0, judge });
	probe.follow(true, 1);
	const sample: CommandJson[] = [{ type: "test.any", params: {} }];
	probe.want([sample]);
	await new Promise((done) => setTimeout(done, 5));
	const refused = probe.refusal(sample);
	expect(refused).not.toBeNull();
	return new (class extends DraftVerdicts {
		override refusal() {
			return refused;
		}
	})("p1");
}

/** An editor that only records what the controls send (no daemon, no hold-back). */
class Recorder extends DocumentEditor {
	readonly sent: string[] = [];
	override apply(commands: CommandJson | CommandJson[]) {
		this.sent.push(`apply ${JSON.stringify(commands)}`);
		return Promise.resolve(undefined);
	}
	override runEdit(_key: string, commands: CommandJson | CommandJson[]) {
		this.sent.push(`run ${JSON.stringify(commands)}`);
	}
	override gesture(): ReturnType<Editor["gesture"]> {
		const sent = this.sent;
		return {
			update: (c: CommandJson | CommandJson[]) =>
				sent.push(`update ${JSON.stringify(c)}`),
			commit: () => {
				sent.push("commit");
				return Promise.resolve();
			},
			cancel: () => Promise.resolve(),
		} as unknown as ReturnType<Editor["gesture"]>;
	}
}

const doc: VideoDocument = fixtureDocument("0".repeat(64), 1);
const segOf = (kind: string) =>
	doc.tracks
		.flatMap((t) => t.segments)
		.find((s) => {
			const a = doc.assets.find((x) => x.id === s.asset_id);
			return a?.kind === kind;
		}) as VideoDocument["tracks"][number]["segments"][number];
const video = segOf("video");
const text = segOf("text");

async function rendered(control: (editor: Recorder) => ReactElement) {
	ranges.clear();
	numbers.clear();
	const editor = new Recorder("p1");
	const html = renderToStaticMarkup(
		<DraftChecksProvider verdicts={await refuseAll()} editor={editor}>
			{control(editor)}
		</DraftChecksProvider>,
	);
	return { html, editor };
}

/** The slider `name` and its number field: each way to send a value sends. */
function sendsEveryWay(editor: Recorder, name: string, value: number) {
	const range = ranges.get(name);
	const field = numbers.get(name);
	expect(range, `slider ${name}`).toBeDefined();
	expect(field, `field ${name}`).toBeDefined();
	range.slide.step(value);
	const drag = range.slide.begin();
	drag.update(value);
	drag.commit();
	field.onCommit(value);
	const kinds = editor.sent.map((s) => s.split(" ")[0]);
	expect(kinds).toEqual(["run", "update", "commit", "apply"]);
}

describe("a refused free value is dimmed, not held back (#1534)", () => {
	test("SliderRow (the inspector's opacity row)", async () => {
		const selection = new Selection();
		selection.select(video.id);
		const { html, editor } = await rendered((e) => (
			<Inspector
				projectId="p1"
				doc={doc}
				selection={selection}
				playback={new Playback()}
				editor={e}
			/>
		));
		expect(html).toMatch(/data-field="props.opacity"[^>]*data-draft-refused/);
		sendsEveryWay(editor, "opacity", 50);
	});

	test("LookSlider (motion blur)", async () => {
		const { html, editor } = await rendered((e) => (
			<BasicLook
				doc={doc}
				segment={video}
				asset={doc.assets.find((a) => a.id === video.asset_id)}
				editor={e}
				timeUs={0}
				onSeek={() => {}}
			/>
		));
		expect(html).toMatch(
			/data-field="props.motion_blur"[^>]*data-draft-refused/,
		);
		sendsEveryWay(editor, "motion_blur", 0);
	});

	test("the text size slider and field", async () => {
		const { html, editor } = await rendered((e) => (
			<TextFields doc={doc} segment={text} editor={e} families={[]} />
		));
		expect(html).toContain("data-draft-refused");
		sendsEveryWay(editor, "font_size", 40);
	});

	test("the speed slider and field", async () => {
		const { html, editor } = await rendered((e) => (
			<SpeedTab segment={video} editor={e} playheadUs={0} />
		));
		expect(html).toContain("data-draft-refused");
		const range = [...ranges.values()][0];
		expect(range).toBeDefined();
		range.slide.step(60);
		const drag = range.slide.begin();
		drag.update(60);
		drag.commit();
		expect(editor.sent.map((s) => s.split(" ")[0])).toEqual([
			"run",
			"update",
			"commit",
		]);
	});

	test("the animation length", async () => {
		const animated = {
			...video,
			props: {
				...video.props,
				animation_in: animationPresets("in")[0]?.id as string,
				animation_in_us: 500_000,
			},
		};
		const { html, editor } = await rendered((e) => (
			<AnimationPanel segment={animated} editor={e} />
		));
		expect(html).toContain("data-draft-refused");
		const range = [...ranges.values()][0];
		const field = [...numbers.values()][0];
		expect(range).toBeDefined();
		expect(field).toBeDefined();
		range.slide.step(1);
		const drag = range.slide.begin();
		drag.update(1);
		drag.commit();
		field.onCommit(1);
		expect(editor.sent.map((s) => s.split(" ")[0])).toEqual([
			"run",
			"update",
			"commit",
			"apply",
		]);
	});

	test("the mask text: dimmed (its blur handler needs a DOM, not pinned here)", async () => {
		const masked = {
			...video,
			props: { ...video.props, mask: "text", mask_text: "글" },
		};
		const { html } = await rendered((e) => (
			<MaskLook
				doc={doc}
				segment={masked}
				asset={doc.assets.find((a) => a.id === video.asset_id)}
				editor={e}
				timeUs={0}
				onSeek={() => {}}
			/>
		));
		expect(html).toMatch(/data-testid="mask-text"[^>]*data-draft-refused/);
	});

	test("ColorPicker: dimmed and still a picker that opens (a Popover)", async () => {
		const { html } = await rendered(() => (
			<ColorPicker
				name="c"
				label="색"
				value="#123456"
				onPick={() => {}}
				asks={(hex: string) => [{ type: "test.color", params: { hex } }]}
			/>
		));
		expect(html).toMatch(/data-testid="color-c"/);
		expect(html).toContain('aria-haspopup="dialog"');
		expect(html).toContain('data-draft-refused="draft_unsupported"');
	});
});
