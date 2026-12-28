// The inspector's shared controls in a CapCut draft project (#1534): a number field, a colour field, a select and a
// checkbox ask about the edit they send, and dim when the daemon refuses it; every edit the editor sends is held
// back when the daemon already refused it. The fake daemon refuses everything or nothing it is asked: which edits
// are refused is the daemon's, never written here.
import { afterEach, describe, expect, test } from "bun:test";
import type { VideoDocument } from "@fishcut/core/document";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sampleDocument } from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	DocumentEditor,
	DraftButton,
	DraftCheckbox,
	DraftChecksProvider,
	DraftSelect,
	DraftVerdicts,
	useDraftCheck,
} from "../src/features/edit/index.ts";
import { Selection } from "../src/features/select-segment/index.ts";
import { DraftSegmentsButton } from "../src/pages/editor/ui/DraftSegmentsButton.tsx";
import type {
	CommandJson,
	DraftJudgeAnswer,
	DraftVerdict,
} from "../src/shared/api/index.ts";
import { Radio, RadioGroup, Switch } from "../src/shared/ui/index.ts";
import { ColorPicker } from "../src/widgets/inspector/ui/ColorPicker.tsx";
import { NumberInput } from "../src/widgets/inspector/ui/inputs.tsx";

/** A switch dimmed the way the inspector's switches are (`useDraftCheck(...).dimmed`). */
function AskingSwitch() {
	const check = useDraftCheck(cmd(true));
	return (
		<Switch checked={false} onCheckedChange={() => {}} {...check.dimmed} />
	);
}

/** A chip of a radio group dimmed the way 배경 채우기 is: Base UI must keep the attributes it is given. */
function AskingChip() {
	const check = useDraftCheck(cmd("chip"));
	return (
		<RadioGroup value="a" onValueChange={() => {}}>
			<Radio look="chip" value="b" {...check.dimmed}>
				b
			</Radio>
		</RadioGroup>
	);
}

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

/** A placeholder command carrying the value a control would send: the store never reads what it means. */
const cmd = (value: unknown): CommandJson[] => [
	{ type: "test.set", params: { value: value as never } },
];

/** Verdicts from a fake daemon that answers `verdict` for every case, settled. */
async function verdictsSaying(
	verdict: DraftVerdict | ((c: CommandJson[]) => DraftVerdict),
	asked: CommandJson[][],
): Promise<DraftVerdicts> {
	const judge = async (
		_id: string,
		cases: { [key: string]: CommandJson[] },
	): Promise<DraftJudgeAnswer> => ({
		revision: 1,
		verdicts: Object.fromEntries(
			Object.entries(cases).map(([k, c]) => [
				k,
				typeof verdict === "function" ? verdict(c) : verdict,
			]),
		),
	});
	const v = new DraftVerdicts("p1", { debounceMs: 0, judge });
	v.follow(true, 1);
	// what the controls ask about (a static render runs no effects)
	v.want(asked);
	await new Promise((done) => setTimeout(done, 5));
	return v;
}

const REFUSED: DraftVerdict = {
	refused: { code: "draft_unsupported", message: "refused by the fake daemon" },
	warnings: [],
};
const WRITTEN: DraftVerdict = { warnings: [] };

function render(v: DraftVerdicts, control: ReactElement): string {
	return renderToStaticMarkup(
		<DraftChecksProvider verdicts={v} editor={new DocumentEditor("p1")}>
			{control}
		</DraftChecksProvider>,
	);
}

/** Each shared control with the case it asks about (the value its builder sends one step away). */
const controls: [string, ReactElement, CommandJson[]][] = [
	[
		"number field",
		createElement(NumberInput, {
			name: "n",
			value: 3,
			step: 1,
			onCommit: () => {},
			asks: (v: number) => cmd(v),
		}),
		cmd(4),
	],
	[
		"colour field",
		createElement(ColorPicker, {
			name: "c",
			label: "색",
			value: "#123456",
			onPick: () => {},
			asks: (hex: string) => cmd(hex),
		}),
		cmd("#FFFFFF"),
	],
	[
		"checkbox",
		createElement(DraftCheckbox, {
			checked: false,
			commandsOf: (on: boolean) => cmd(on),
			onCheck: () => {},
		}),
		cmd(true),
	],
	[
		"button",
		<DraftButton key="b" commands={cmd("button")} onPress={() => {}}>
			b
		</DraftButton>,
		cmd("button"),
	],
	["switch", <AskingSwitch key="s" />, cmd(true)],
	["radio chip", <AskingChip key="r" />, cmd("chip")],
];

describe("the shared controls ask and dim (#1534)", () => {
	for (const [name, control, asked] of controls)
		test(`${name}: dimmed with the reason when refused, plain when not`, async () => {
			const refused = render(await verdictsSaying(REFUSED, [asked]), control);
			expect(refused).toContain('aria-disabled="true"');
			expect(refused).toContain('data-draft-refused="draft_unsupported"');
			expect(refused).toContain('title="refused by the fake daemon"');
			const written = render(await verdictsSaying(WRITTEN, [asked]), control);
			expect(written).not.toContain("data-draft-refused");
		});
});

describe("a select asks about every choice (#1534)", () => {
	test("only the refused choice is a disabled option with its reason; the select itself stays", async () => {
		const select = (
			<DraftSelect<"a" | "b" | "c">
				value="a"
				choices={["a", "b", "c"]}
				labelOf={(c) => c}
				commandsOf={(c) => cmd(c)}
				onPick={() => {}}
				asking
			/>
		);
		// the fake daemon refuses the made-up choice "b" and nothing else
		const html = render(
			await verdictsSaying(
				(c) =>
					(c[0]?.params as { value?: string } | undefined)?.value === "b"
						? REFUSED
						: WRITTEN,
				[cmd("b"), cmd("c")],
			),
			select,
		);
		expect(html).toContain('class="select-control select-overlay"');
		expect(html).toContain(
			'<option value="b" disabled="" title="refused by the fake daemon">b</option>',
		);
		expect(html).toContain('<option value="c">c</option>');
		expect(html).not.toContain("aria-disabled");
	});
});

describe("every edit the editor sends passes the verdicts (#1534)", () => {
	test("a refused batch is not sent and its reason shows; any other batch is sent", async () => {
		const sent: string[] = [];
		globalThis.fetch = (async (url: string) => {
			sent.push(String(url));
			return new Response(JSON.stringify({ revision: 1, entry: null }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as unknown as typeof fetch;
		const editor = new DocumentEditor("p1");
		const v = await verdictsSaying(REFUSED, [cmd("x")]);
		editor.setDraftRefusal((c) => v.refusal(c));
		await editor.apply(cmd("x"), "refused");
		editor.runEdit("k", cmd("x"), "refused run");
		expect(sent).toEqual([]);
		expect(editor.store.get().error).toBe("refused by the fake daemon");
		await editor.apply(cmd("y"), "not asked");
		expect(sent).toHaveLength(1);
		editor.setDraftRefusal(undefined);
		await editor.apply(cmd("x"), "no verdicts");
		expect(sent).toHaveLength(2);
	});

	/** The fake daemon for the editor: answers every request, records its path, a drag's begin with an id. */
	function recordSends(): string[] {
		const sent: string[] = [];
		globalThis.fetch = (async (url: string) => {
			sent.push(new URL(String(url), "http://x").pathname);
			return new Response(
				JSON.stringify({ revision: 1, entry: null, gesture_id: "g1" }),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as unknown as typeof fetch;
		return sent;
	}

	test("the same batch is sent once the answers were dropped (a draft write without a revision, a reconnect)", async () => {
		const sent = recordSends();
		const editor = new DocumentEditor("p1");
		const v = await verdictsSaying(REFUSED, [cmd("x")]);
		editor.setDraftRefusal((c) => v.refusal(c));
		await editor.apply(cmd("x"), "refused");
		expect(sent).toEqual([]);
		v.invalidate();
		await editor.apply(cmd("x"), "after the drop");
		expect(sent).toHaveLength(1);
	});

	test("never held back: not a draft project, an error, a missing answer, a drag", async () => {
		const sent = recordSends();
		const editor = new DocumentEditor("p1");
		const hold = (v: DraftVerdicts) =>
			editor.setDraftRefusal((c) => v.refusal(c));
		// not a draft project: the daemon would refuse, nothing is asked or held back
		const plain = new DraftVerdicts("p1", {
			debounceMs: 0,
			judge: async () => ({ revision: 1, verdicts: {} }),
		});
		plain.follow(false, 1);
		plain.want([cmd("x")]);
		hold(plain);
		await editor.apply(cmd("x"), "plain");
		expect(sent).toHaveLength(1);
		// the judge failed
		const failed = new DraftVerdicts("p1", {
			debounceMs: 0,
			judge: async () => {
				throw new Error("no daemon");
			},
		});
		failed.follow(true, 1);
		failed.want([cmd("x")]);
		await new Promise((done) => setTimeout(done, 5));
		hold(failed);
		await editor.apply(cmd("x"), "error");
		expect(sent).toHaveLength(2);
		// the answer has no verdict for this case
		const missing = await verdictsSaying(REFUSED, []);
		hold(missing);
		await editor.apply(cmd("x"), "missing");
		expect(sent).toHaveLength(3);
		// a drag is never held back, even with the batch refused: its commit is judged by the daemon
		const refused = await verdictsSaying(REFUSED, [cmd("x")]);
		hold(refused);
		const drag = editor.gesture("drag");
		drag.update(cmd("x"));
		await drag.commit();
		expect(sent.filter((p) => p.includes("/gesture/"))).not.toEqual([]);
		expect(editor.store.get().error).toBeNull();
	});
});

describe("the band names the 조각 outside the draft (#1534)", () => {
	test("a refusal with details.segments, sent or held back, gives the band its 조각; another refusal none", async () => {
		const answers = [
			{
				status: 409,
				body: {
					error: {
						code: "draft_unsupported",
						message:
							"a 조각 of this project is not in CapCut's draft: seg_left",
						details: { segments: ["seg_left"], reimport: "/x" },
					},
				},
			},
			{
				status: 409,
				body: {
					error: { code: "draft_unsupported", message: "another cause" },
				},
			},
		];
		globalThis.fetch = (async () => {
			const a = answers.shift() ?? { status: 200, body: { revision: 1 } };
			return new Response(JSON.stringify(a.body), {
				status: a.status,
				headers: { "content-type": "application/json" },
			});
		}) as unknown as typeof fetch;
		const editor = new DocumentEditor("p1");
		await editor.apply(cmd("a"), "refused by the commit guard");
		expect(editor.store.get().draftSegments).toEqual(["seg_left"]);
		await editor.apply(cmd("b"), "another refusal");
		expect(editor.store.get().draftSegments).toEqual([]);
		// held back from a verdict that names them
		const v = await verdictsSaying(
			{
				refused: {
					code: "draft_unsupported",
					message: "a 조각 of this project is not in CapCut's draft: seg_left",
					details: { segments: ["seg_left"] },
				},
				warnings: [],
			},
			[cmd("c")],
		);
		editor.setDraftRefusal((c) => v.refusal(c));
		await editor.apply(cmd("c"), "held back");
		expect(editor.store.get().draftSegments).toEqual(["seg_left"]);
		// the button selects them, one per press; only those still in the document count
		const selection = new Selection();
		const docOf = (...ids: string[]) =>
			({
				tracks: [{ id: "t", segments: ids.map((id) => ({ id })) }],
			}) as unknown as VideoDocument;
		const button = (doc: VideoDocument | null) =>
			renderToStaticMarkup(
				<DraftSegmentsButton
					segments={["seg_a", "seg_b"]}
					doc={doc}
					selection={selection}
				/>,
			);
		expect(button(docOf("seg_a", "seg_b", "seg_c"))).toContain(
			"그 조각 선택 (1/2)",
		);
		// seg_b deleted elsewhere: one left, no count
		const one = button(docOf("seg_a", "seg_c"));
		expect(one).toContain("그 조각 선택");
		expect(one).not.toContain("1/2");
		// both gone, or no document yet: no button
		expect(button(docOf("seg_c"))).toBe("");
		expect(button(null)).toBe("");
	});
});

// a97326a9b: concurrently removed clips must disappear from the warning band's selection count.
test("the draft warning can select exactly the named clips still in the live document", () => {
	const doc = sampleDocument();
	const ids = doc.tracks.flatMap((track) =>
		track.segments.map((segment) => segment.id),
	);
	const selection = new Selection();
	for (let mask = 0; mask < 2 ** ids.length; mask++) {
		const current = {
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.filter(
					(s) => (mask & (1 << ids.indexOf(s.id))) !== 0,
				),
			})),
		};
		for (let n = 0; n <= ids.length; n++) {
			const named = ids.slice(0, n);
			const count = named.filter((id) =>
				current.tracks.some((t) => t.segments.some((s) => s.id === id)),
			).length;
			const html = renderToStaticMarkup(
				<DraftSegmentsButton
					doc={current}
					selection={selection}
					segments={[...named, "absent-id"]}
				/>,
			);
			if (count === 0) expect(html).toBe("");
			else if (count === 1) expect(html).toContain(">그 조각 선택<");
			else expect(html).toContain(`그 조각 선택 (1/${count})`);
		}
	}
});

// 7ba1c3ed9: a daemon may decline a drag update without a reason. Closing the drag must still succeed.
test("a refused drag terminates cleanly with every supported shape of explanation", async () => {
	const realFetch = globalThis.fetch;
	try {
		for (const errors of [undefined, [], [{ message: "범위 밖" }]])
			for (const end of ["commit", "cancel"] as const) {
				const calls: string[] = [];
				const received = Promise.withResolvers<void>();
				globalThis.fetch = (async (input: RequestInfo | URL) => {
					const method = String(input).split("/").pop() as string;
					calls.push(method);
					if (method === "update") received.resolve();
					const reply =
						method === "begin"
							? { gesture_id: "g" }
							: method === "update"
								? { accepted: false, errors }
								: { revision: 1 };
					return Response.json(reply);
				}) as typeof fetch;
				const editor = new DocumentEditor("p1");
				const gesture = editor.gesture("trim");
				gesture.update({
					type: "segment.trim",
					params: { segment_id: "clip", edge: "end", to_us: 1000 },
				});
				// The update must have reached the daemon before a cancel; a cancel intentionally drops unsent work.
				await received.promise;
				await gesture[end]();
				expect(gesture.refusal).toBe(errors?.[0]?.message);
				expect(editor.store.get().error).toBeNull();
				expect(calls).toEqual(["begin", "update", end]);
			}
	} finally {
		globalThis.fetch = realFetch;
	}
});
