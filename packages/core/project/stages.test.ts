// Production stages (#1609): the pure judging on synthetic state and facts (no files).
import { describe, expect, test } from "bun:test";
import {
	approvalCard,
	approveStage,
	checkGate,
	documentScriptLines,
	draftSha256,
	emptyStageState,
	finishStage,
	firstScriptDifference,
	GATES,
	gateOfPositionals,
	gateRule,
	nextStage,
	normalizeScriptText,
	parseStageState,
	type ScriptFile,
	STAGES,
	type StageFacts,
	type StageState,
	type StageVerdict,
	scriptLinesSha256,
	serializeStageState,
	stageVerdict,
	stageWhat,
	startStage,
} from "./index.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);
const NOW = "2026-01-01T00:00:00.000Z";

const doc = (lines: unknown[], extra: Record<string, unknown> = {}) => ({
	schema: "fishcut.document",
	script: { lines },
	tracks: [],
	...extra,
});
const line = (id: string, text: string, words: unknown[] = []) => ({
	id,
	text,
	words,
});
const twoLines = doc([line("l1", "첫 줄"), line("l2", "둘째 줄")]);
const APPROVED = "첫 줄\n둘째 줄\n";
const file = (
	text: string | null,
	path: string | null = "approved.txt",
): ScriptFile => ({
	given: "approved.txt",
	path,
	sha256: text === null ? null : A,
	text,
});

function facts(
	files: Record<string, string>,
	document: unknown = twoLines,
	newestExport: StageFacts["newestExport"] = null,
): StageFacts {
	return {
		fileSha256: (path) => files[path] ?? RESEARCH_FILES[path] ?? null,
		scriptLines: documentScriptLines(document),
		draftSha256: draftSha256(document),
		newestExport,
	};
}

function must<T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T {
	if (!r.ok) throw new Error(JSON.stringify(r.error));
	return r.value;
}

const errorCode = (r: { ok: boolean; error?: { code: string } }) =>
	r.ok ? "ok" : r.error?.code;

/** The evidence files of the three stages in front of the script approval: facts, plan research, hook and CTA research. */
const RESEARCH_FILES: Record<string, string> = {
	"facts.md": A,
	"plan.md": A,
	"hook-cta.md": A,
};

/** The facts, the planning research and the hook and CTA research done: what the script approval needs besides the listener check. */
const researched = (f: StageFacts): StageState => {
	let state = emptyStageState();
	for (const [id, path] of [
		["facts", "facts.md"],
		["plan_research", "plan.md"],
		["hook_cta_research", "hook-cta.md"],
	] as const)
		state = must(
			finishStage(state, id, [{ given: path, path, sha256: A }], f, NOW),
		);
	return state;
};

const listenerChecked = (f: StageFacts): StageState =>
	must(
		finishStage(
			researched(f),
			"script_listener_check",
			[{ given: "review_1.md", path: "review_1.md", sha256: A }],
			f,
			NOW,
		),
	);

/** The listener check done on review_1.md (sha A) and the script file `text` approved. */
function approvedScript(f: StageFacts, text = APPROVED): StageState {
	return must(
		approveStage(
			listenerChecked(f),
			"script_approval",
			"좋아요",
			f,
			NOW,
			file(text),
		),
	);
}

describe("stage-rules.json", () => {
	test("every required stage and gate stage exists", () => {
		const known = new Set(STAGES.map((s) => s.id));
		for (const s of STAGES)
			for (const r of s.requires) expect(known).toContain(r);
		for (const g of GATES) for (const s of g.stages) expect(known).toContain(s);
	});
	test("approval stages bind, the others name their evidence", () => {
		for (const s of STAGES) {
			if (s.approval) expect(s.binds).toBeDefined();
			else expect(s.evidence).toBeDefined();
		}
	});
});

describe("parseStageState", () => {
	// V1 c4d2d5ba4: script approvals survive restart with exactly the text the person reviewed.
	test("a reloaded approval keeps each script line and permits synthesis after a timing-only edit", () => {
		const synth = gateRule("speech.synthesize");
		if (!synth) throw new Error("missing speech gate");
		for (let count = 1; count <= 9; count++) {
			const texts = Array.from(
				{ length: count },
				(_, i) => `대본 ${i + 1} / ${count}`,
			);
			const original = doc(texts.map((s, i) => line(`L${i}`, s)));
			const files = { "review_1.md": A, "approved.txt": A };
			const approved = approvedScript(facts(files, original), texts.join("\n"));
			const reopened = must(parseStageState(serializeStageState(approved)));
			expect(reopened.stages.script_approval?.script_lines).toEqual(texts);
			expect(reopened.stages.script_approval?.quote).toBe("좋아요");
			const timed = doc(
				texts.map((s, i) =>
					line(`L${i}`, s, [
						{ text: s, start_us: i * 100_003, end_us: (i + 1) * 100_003 },
					]),
				),
			);
			expect(checkGate(reopened, synth, facts(files, timed)).allowed).toBe(
				true,
			);
			for (let changed = 0; changed < count; changed++) {
				const draft = doc(
					texts.map((s, i) => line(`L${i}`, i === changed ? `${s} 수정` : s)),
				);
				expect(checkGate(reopened, synth, facts(files, draft)).allowed).toBe(
					false,
				);
			}
		}
	});

	test("no file is the empty state; a written state reads back", () => {
		expect(must(parseStageState(undefined)).stages).toEqual({});
		const state = approvedScript(facts({ "review_1.md": A }));
		expect(must(parseStageState(serializeStageState(state)))).toEqual(state);
	});
	test.each([
		["not JSON", "{"],
		["another schema", '{"schema":"x","version":1,"stages":{}}'],
		[
			"an unknown stage",
			'{"schema":"fishcut.stages","version":1,"stages":{"render":{"status":"done"}}}',
		],
		[
			"a bad status",
			'{"schema":"fishcut.stages","version":1,"stages":{"facts":{"status":"ok"}}}',
		],
		[
			"a bad sha256",
			'{"schema":"fishcut.stages","version":1,"stages":{"script_approval":{"status":"done","script_sha256":"x"}}}',
		],
		[
			"a bad evidence item",
			'{"schema":"fishcut.stages","version":1,"stages":{"facts":{"status":"done","evidence":[{"path":"facts.md"}]}}}',
		],
		[
			"bad script lines",
			'{"schema":"fishcut.stages","version":1,"stages":{"script_approval":{"status":"done","script_lines":[1]}}}',
		],
	])("a broken file is an error, never empty: %s", (_why, text) => {
		expect(errorCode(parseStageState(text))).toBe("stages_invalid");
	});
});

describe("script lines", () => {
	test("only white space at the line ends and the line ends are normalized; order is kept", () => {
		expect(normalizeScriptText("  첫 줄 \r\n\n둘째 줄\t  \r")).toEqual([
			"첫 줄",
			"둘째 줄",
		]);
		expect(normalizeScriptText("첫  줄")).toEqual(["첫  줄"]);
		expect(normalizeScriptText("둘째 줄\n첫 줄")).toEqual(["둘째 줄", "첫 줄"]);
	});
	test("the document's lines leave out ids, speakers and word times", () => {
		const timed = doc([
			{
				...line("x9", "첫 줄 ", [{ id: "x9.w1", start_us: 0, end_us: 9 }]),
				speaker: "clawd",
			},
			line("x10", "  둘째 줄\t"),
		]);
		expect(documentScriptLines(timed)).toEqual(documentScriptLines(twoLines));
		expect(documentScriptLines(doc([]))).toEqual([]);
		expect(documentScriptLines({ script: {} })).toBeNull();
	});
	test("the first difference names the line and both sentences", () => {
		expect(firstScriptDifference(["a", "b"], ["a", "c"])).toEqual({
			line: 2,
			approved: "b",
			document: "c",
		});
		expect(firstScriptDifference(["a"], ["a", "b"])).toEqual({
			line: 2,
			approved: null,
			document: "b",
		});
		expect(firstScriptDifference(["a"], ["a"])).toBeNull();
	});
	test("the draft hash leaves out notes only", () => {
		expect(draftSha256({ ...twoLines, notes: [{ id: "n1" }] })).toBe(
			draftSha256(twoLines),
		);
		expect(draftSha256({ ...twoLines, tracks: [{ id: "t" }] })).not.toBe(
			draftSha256(twoLines),
		);
	});
});

describe("stage done and approve", () => {
	const f = facts({ "facts.md": A, "notes.md": B, "review_1.md": A });

	test("a person's approval stage cannot be made done by stage done", () => {
		expect(
			errorCode(
				finishStage(
					emptyStageState(),
					"script_approval",
					[{ given: "review_1.md", path: "review_1.md", sha256: A }],
					f,
					NOW,
				),
			),
		).toBe("needs_approval");
	});
	test.each([
		["no file", [], "evidence_missing"],
		[
			"outside the project",
			[{ given: "/tmp/facts.md", path: null, sha256: A }],
			"evidence_outside_project",
		],
		[
			"a missing file",
			[{ given: "facts.md", path: "facts.md", sha256: null }],
			"evidence_not_found",
		],
		[
			"the wrong name",
			[{ given: "notes.md", path: "notes.md", sha256: B }],
			"evidence_name",
		],
	])("facts is refused with %s", (_why, files, code) => {
		expect(
			errorCode(finishStage(emptyStageState(), "facts", files, f, NOW)),
		).toBe(code);
	});
	test("facts is done with facts.md and its sha256", () => {
		const state = must(
			finishStage(
				emptyStageState(),
				"facts",
				[{ given: "facts.md", path: "facts.md", sha256: A }],
				f,
				NOW,
			),
		);
		expect(state.stages.facts?.evidence).toEqual([
			{ path: "facts.md", sha256: A },
		]);
		expect(stageVerdict(state, "facts", f).status).toBe("done");
	});
	test("the listener check takes a review_<n>.md in a subfolder too", () => {
		expect(
			errorCode(
				finishStage(
					emptyStageState(),
					"script_listener_check",
					[
						{
							given: "script/review_2.md",
							path: "script/review_2.md",
							sha256: A,
						},
					],
					f,
					NOW,
				),
			),
		).toBe("ok");
	});
	test("approval needs a quote with words in it", () => {
		for (const quote of [undefined, "", "   "])
			expect(
				errorCode(
					approveStage(emptyStageState(), "draft_approval", quote, f, NOW),
				),
			).toBe("quote_missing");
	});
	test("a non-approval stage cannot be approved", () => {
		expect(
			errorCode(approveStage(emptyStageState(), "facts", "네", f, NOW)),
		).toBe("not_an_approval_stage");
	});
	test("the script approval needs the listener check first", () => {
		expect(
			errorCode(
				approveStage(
					emptyStageState(),
					"script_approval",
					"네",
					f,
					NOW,
					file(APPROVED),
				),
			),
		).toBe("stage_requires");
	});
	test.each([
		["no --script", undefined, "script_missing"],
		[
			"a file outside the project",
			file(APPROVED, null),
			"script_outside_project",
		],
		["no such file", file(null), "script_not_found"],
		["an empty file", file(""), "script_file_empty"],
		["a file of blank lines", file(" \n\t\n"), "script_file_empty"],
	])("the script approval is refused with %s", (_why, script, code) => {
		expect(
			errorCode(
				approveStage(
					listenerChecked(f),
					"script_approval",
					"네",
					f,
					NOW,
					script,
				),
			),
		).toBe(code);
	});
	test("--script is refused on the draft approval", () => {
		expect(
			errorCode(
				approveStage(
					emptyStageState(),
					"draft_approval",
					"네",
					f,
					NOW,
					file(APPROVED),
				),
			),
		).toBe("script_not_used");
	});
	test("the script approval keeps the file, its lines and their hash; the document may be empty", () => {
		const empty = facts({ "review_1.md": A }, doc([]));
		const state = approvedScript(empty);
		const r = state.stages.script_approval;
		expect(r?.script_file).toEqual({ path: "approved.txt", sha256: A });
		expect(r?.script_lines).toEqual(["첫 줄", "둘째 줄"]);
		expect(r?.script_sha256).toBe(scriptLinesSha256(["첫 줄", "둘째 줄"]));
		expect(r?.quote).toBe("좋아요");
		expect(stageVerdict(state, "script_approval", empty).status).toBe("done");
	});
	test("approving again keeps the earlier approval in the history; only the newest counts", () => {
		const state = approvedScript(f);
		const again = must(
			approveStage(
				state,
				"script_approval",
				"고친 대본 좋아요",
				f,
				NOW,
				file("새 줄\n"),
			),
		);
		const r = again.stages.script_approval;
		expect(r?.script_lines).toEqual(["새 줄"]);
		expect(r?.history).toEqual([
			{
				approved_at: NOW,
				quote: "좋아요",
				script_file: { path: "approved.txt", sha256: A },
				script_sha256: scriptLinesSha256(["첫 줄", "둘째 줄"]),
			},
		]);
	});
	test("starting a done approval over moves it to the history", () => {
		const r = must(startStage(approvedScript(f), "script_approval", NOW));
		expect(r.restarted).toBe(true);
		expect(r.state.stages.script_approval?.status).toBe("in_progress");
		expect(r.state.stages.script_approval?.script_lines).toBeUndefined();
		expect(r.state.stages.script_approval?.history?.[0]?.quote).toBe("좋아요");
	});
});

describe("the approval cards of the chat (#2791)", () => {
	const files = { "review_1.md": A, "visual.md": B };
	const f = facts(files);
	const checked = () =>
		must(
			finishStage(
				emptyStageState(),
				"visual_check",
				[{ given: "visual.md", path: "visual.md", sha256: B }],
				f,
				NOW,
			),
		);
	const draftCard = () => must(approvalCard(checked(), "draft_approval", f));

	test("the script card has every line the approval keeps, and the hash of exactly those lines", () => {
		const text = `  첫 줄 \n\n${"긴 줄 ".repeat(4000)}\n${Array.from({ length: 300 }, (_, i) => `${i}번째 줄`).join("\n")}`;
		const card = must(
			approvalCard(listenerChecked(f), "script_approval", f, file(text)),
		);
		expect(card.script_lines).toEqual(normalizeScriptText(text));
		expect(card.script_lines).toHaveLength(302);
		const record = must(
			approveStage(
				listenerChecked(f),
				"script_approval",
				{ card: card.sha256 },
				f,
				NOW,
				file(text),
			),
		).stages.script_approval;
		expect(record?.script_lines).toEqual(card.script_lines);
		expect(record?.script_sha256).toBe(card.sha256);
	});
	test("a card approval says it was a card and has no words; it opens the gate like words do", () => {
		const state = must(
			approveStage(
				checked(),
				"draft_approval",
				{ card: draftCard().sha256 },
				f,
				NOW,
			),
		);
		expect(state.stages.draft_approval).toEqual({
			status: "done",
			done_at: NOW,
			approved_at: NOW,
			quote: "",
			via: "card",
			draft_sha256: draftSha256(twoLines) ?? "",
		});
		const reopened = must(parseStageState(serializeStageState(state)));
		const exp = gateRule("export");
		if (!exp) throw new Error("no export gate");
		expect(checkGate(reopened, exp, f).allowed).toBe(true);
		const edited = facts(files, doc([line("l1", "고친 줄")]));
		expect(checkGate(reopened, exp, edited).allowed).toBe(false);
	});
	test.each([
		[
			"script",
			() =>
				approveStage(
					listenerChecked(f),
					"script_approval",
					{ card: scriptLinesSha256(["첫 줄"]) },
					f,
					NOW,
					file("첫 줄!\n"),
				),
		],
		[
			"draft",
			() =>
				approveStage(
					checked(),
					"draft_approval",
					{ card: draftCard().sha256 },
					facts(files, doc([line("l1", "고친 줄")])),
					NOW,
				),
		],
	])(
		"a %s that is not the one on the card is not recorded",
		(_what, approve) => {
			expect(errorCode(approve())).toBe("approval_changed");
		},
	);
	test("no card for what would be refused: an earlier stage, an empty or missing script, a document that cannot be read", () => {
		const card = (state: StageState, id: string, given?: ScriptFile, now = f) =>
			errorCode(approvalCard(state, id, now, given));
		expect(card(emptyStageState(), "script_approval", file(APPROVED))).toBe(
			"stage_requires",
		);
		const ready = listenerChecked(f);
		expect(card(ready, "script_approval")).toBe("script_missing");
		expect(card(ready, "script_approval", file(" \n"))).toBe(
			"script_file_empty",
		);
		expect(card(ready, "script_approval", file(null))).toBe("script_not_found");
		expect(card(ready, "script_approval", file(APPROVED, null))).toBe(
			"script_outside_project",
		);
		expect(card(checked(), "draft_approval", undefined, facts(files, 1))).toBe(
			"document_unreadable",
		);
		expect(card(ready, "facts")).toBe("not_an_approval_stage");
	});
	test("the draft card needs the visual check whose files it shows; the approval in words does not", () => {
		expect(draftCard().shows).toEqual(["visual.md"]);
		expect(
			errorCode(approvalCard(emptyStageState(), "draft_approval", f)),
		).toBe("stage_requires");
		const redrawn = facts({ ...files, "visual.md": A });
		expect(errorCode(approvalCard(checked(), "draft_approval", redrawn))).toBe(
			"stage_requires",
		);
		expect(
			errorCode(
				approveStage(emptyStageState(), "draft_approval", "네", f, NOW),
			),
		).toBe("ok");
	});
	describe("the draft card's hash is of all it shows", () => {
		const other = "c".repeat(64);
		const check = (...evidence: [path: string, sha256: string][]) => {
			const now = facts({ ...files, ...Object.fromEntries(evidence) });
			const state = must(
				finishStage(
					checked(),
					"visual_check",
					evidence.map(([path, sha256]) => ({ given: path, path, sha256 })),
					now,
					NOW,
				),
			);
			return { state, now };
		};
		const press = ({ state, now }: ReturnType<typeof check>, card: string) =>
			errorCode(approveStage(state, "draft_approval", { card }, now, NOW));

		test.each<[string, [string, string][]]>([
			["the same file with other words", [["visual.md", other]]],
			["another file with the same words", [["other.md", B]]],
			[
				"one file more",
				[
					["visual.md", B],
					["sheet.png", other],
				],
			],
		])(
			"a visual check that was done again with %s is not the one on the card",
			(_what, evidence) => {
				expect(press(check(...evidence), draftCard().sha256)).toBe(
					"approval_changed",
				);
			},
		);
		test("the same check done again is, in any order of its files", () => {
			expect(press(check(["visual.md", B]), draftCard().sha256)).toBe("ok");
			const one: [string, string] = ["visual.md", B];
			const two: [string, string] = ["sheet.png", other];
			const both = check(one, two);
			const { sha256 } = must(
				approvalCard(both.state, "draft_approval", both.now),
			);
			expect(press(check(two, one), sha256)).toBe("ok");
		});
		test("a check whose file changed since is not done, also when 「승인」 is pressed", () => {
			const redrawn = facts({ ...files, "visual.md": other });
			expect(
				press({ state: checked(), now: redrawn }, draftCard().sha256),
			).toBe("stage_requires");
		});
		test("the video's name and its segments change it; a note, a guide line and the grid do not", () => {
			const segment = { id: "s", start_us: 0, duration_us: 1_000_000 };
			const named = (extra: Record<string, unknown>) => ({
				state: checked(),
				now: facts(files, doc([], { name: "하늘", ...extra })),
			});
			const before = named({});
			const { sha256 } = must(
				approvalCard(before.state, "draft_approval", before.now),
			);
			expect(press(named({ name: "바다" }), sha256)).toBe("approval_changed");
			expect(
				press(named({ tracks: [{ id: "t", segments: [segment] }] }), sha256),
			).toBe("approval_changed");
			expect(
				press(named({ notes: ["n"], guides: ["g"], grid: { x: 1 } }), sha256),
			).toBe("ok");
		});
		test("what is recorded is the hash of the document alone, which the gates compare", () => {
			const { stages } = must(
				approveStage(
					checked(),
					"draft_approval",
					{ card: draftCard().sha256 },
					f,
					NOW,
				),
			);
			expect(stages.draft_approval?.draft_sha256).toBe(
				draftSha256(twoLines) ?? "",
			);
		});
	});
	test("an approval that says neither words nor a card does not count, and nor does one that says both", () => {
		const record = must(
			approveStage(
				checked(),
				"draft_approval",
				{ card: draftCard().sha256 },
				f,
				NOW,
			),
		).stages.draft_approval;
		if (!record) throw new Error("not recorded");
		const status = (draft_approval: typeof record) =>
			stageVerdict(
				{ ...checked(), stages: { ...checked().stages, draft_approval } },
				"draft_approval",
				f,
			).status;
		const { via: _via, ...silent } = record;
		expect(status(record)).toBe("done");
		expect(status(silent)).toBe("stale");
		expect(status({ ...record, quote: "네" })).toBe("stale");
	});
	// The build before `via` refuses a whole stages.json whose history has an approval without a text `quote`.
	test("a card approval stays in the history with a quote an older build can read", () => {
		const first = must(
			approveStage(
				checked(),
				"draft_approval",
				{ card: draftCard().sha256 },
				f,
				NOW,
			),
		);
		const again = must(approveStage(first, "draft_approval", "좋아요", f, NOW));
		expect(again.stages.draft_approval?.via).toBeUndefined();
		expect(again.stages.draft_approval?.history).toEqual([
			{
				approved_at: NOW,
				quote: "",
				via: "card",
				draft_sha256: draftSha256(twoLines) ?? "",
			},
		]);
		expect(
			must(parseStageState(serializeStageState(again))).stages.draft_approval,
		).toEqual(again.stages.draft_approval);
	});
	test.each([
		["words, then a card, then words", ["네", undefined, "좋아요"]],
		["a card, then words, then a card", [undefined, "네", undefined]],
	])(
		"%s: every one is kept as it was given, and the file reads back each time",
		(_order, given) => {
			let state = checked();
			for (const words of given)
				state = must(
					parseStageState(
						serializeStageState(
							must(
								approveStage(
									state,
									"draft_approval",
									words ?? { card: draftCard().sha256 },
									f,
									NOW,
								),
							),
						),
					),
				);
			const last = state.stages.draft_approval;
			expect(
				[...(last?.history ?? []), last].map((approval) => ({
					quote: approval?.quote,
					via: approval?.via,
				})),
			).toEqual(
				given.map((words) =>
					words === undefined
						? { quote: "", via: "card" }
						: { quote: words, via: undefined },
				),
			);
			expect(stageVerdict(state, "draft_approval", f).status).toBe("done");
		},
	);
	test.each(["", "  \n", undefined])(
		"without a card, %j is no words (quote_missing)",
		(quote) => {
			expect(
				errorCode(approveStage(checked(), "draft_approval", quote, f, NOW)),
			).toBe("quote_missing");
		},
	);
	test.each([
		'"via":"cards"',
		'"history":[{"approved_at":"t","quote":"","via":1}]',
	])("stages.json is refused with %s", (fields) => {
		expect(
			errorCode(
				parseStageState(
					`{"schema":"fishcut.stages","version":1,"stages":{"draft_approval":{"status":"done",${fields}}}}`,
				),
			),
		).toBe("stages_invalid");
	});
});

describe("stage check", () => {
	const synth = gateRule("speech.synthesize");
	const exp = gateRule("export");
	const upload = gateRule("publish.upload");
	if (!synth || !exp || !upload) throw new Error("gates missing");
	const files = { "review_1.md": A, "visual.md": B };

	test("speech synthesize is blocked without an approval", () => {
		const blocked = checkGate(emptyStageState(), synth, facts(files));
		expect(blocked.allowed).toBe(false);
		expect(blocked.blocked).toEqual([
			{ stage: "script_approval", reason: "not started" },
		]);
	});
	test("it runs when the document's script is the approved one, also after aligning", () => {
		const state = approvedScript(facts(files));
		expect(checkGate(state, synth, facts(files)).allowed).toBe(true);
		const aligned = doc([
			line("l1", "첫 줄", [
				{ id: "l1.w1", text: "첫", start_us: 0, end_us: 1 },
			]),
			line("l2", "둘째 줄"),
		]);
		expect(checkGate(state, synth, facts(files, aligned)).allowed).toBe(true);
	});
	test("white space at the line ends alone is the same script", () => {
		const state = approvedScript(facts(files), "첫 줄   \n  둘째 줄\t\n\n");
		const spaced = doc([line("l1", "첫 줄 "), line("l2", " 둘째 줄")]);
		expect(checkGate(state, synth, facts(files, spaced)).allowed).toBe(true);
	});
	test("one line that differs blocks and names the line and both sentences", () => {
		const state = approvedScript(facts(files));
		const changed = doc([line("l1", "첫 줄"), line("l2", "고친 줄")]);
		const v = checkGate(state, synth, facts(files, changed));
		expect(v.allowed).toBe(false);
		expect(v.blocked).toEqual([
			{
				stage: "script",
				reason:
					'the approved script and the document\'s script differ at line 2: approved "둘째 줄", document "고친 줄"',
			},
		]);
	});
	test("an empty document script blocks and points to script.set", () => {
		const state = approvedScript(facts(files));
		const v = checkGate(state, synth, facts(files, doc([])));
		expect(v.allowed).toBe(false);
		expect(v.blocked[0]?.reason).toContain(
			"put the approved script in with script.set",
		);
	});
	test("a changed listener check file makes the approval stale", () => {
		const state = approvedScript(facts(files));
		const v = checkGate(state, synth, facts({ ...files, "review_1.md": B }));
		expect(v.allowed).toBe(false);
		expect(v.blocked[0]?.reason).toContain("needs script_listener_check");
	});
	test("an unreadable document blocks", () => {
		const state = approvedScript(facts(files));
		const v = checkGate(state, synth, { ...facts(files), scriptLines: null });
		expect(v.allowed).toBe(false);
		expect(v.blocked[0]?.reason).toBe("document.json cannot be read");
	});
	test("a hand-edited approval whose lines do not match its hash is stale", () => {
		const state = approvedScript(facts(files));
		const r = state.stages.script_approval;
		if (!r) throw new Error("no record");
		const forged: StageState = {
			...state,
			stages: {
				...state.stages,
				script_approval: { ...r, script_lines: ["다른 줄"] },
			},
		};
		expect(checkGate(forged, synth, facts(files)).allowed).toBe(false);
	});

	function readyForExport(f: StageFacts) {
		const visual = must(
			finishStage(
				emptyStageState(),
				"visual_check",
				[{ given: "visual.md", path: "visual.md", sha256: B }],
				f,
				NOW,
			),
		);
		return must(approveStage(visual, "draft_approval", "내보내세요", f, NOW));
	}

	test("export needs the visual check and the draft approval of this document", () => {
		const f = facts(files);
		expect(
			checkGate(emptyStageState(), exp, f).blocked.map((b) => b.stage),
		).toEqual(["visual_check", "draft_approval"]);
		const state = readyForExport(f);
		expect(checkGate(state, exp, f).allowed).toBe(true);
		const noted = { ...twoLines, notes: [{ id: "n1", text: "메모" }] };
		expect(checkGate(state, exp, facts(files, noted)).allowed).toBe(true);
		const edited = { ...twoLines, tracks: [{ id: "trk" }] };
		const v = checkGate(state, exp, facts(files, edited));
		expect(v.allowed).toBe(false);
		expect(v.blocked[0]?.reason).toContain(
			"the document changed since the approval",
		);
	});
	test("publish upload needs an export written after the draft approval", () => {
		const f = facts(files);
		const state = readyForExport(f);
		expect(checkGate(state, upload, f).blocked).toEqual([
			{
				stage: "export",
				reason:
					"the project has no export yet (no MP4 in the result folder); for a video exported by another editor, pass it with --file",
			},
		]);
		const old = facts(files, twoLines, {
			path: "exports/a.mp4",
			mtime_ms: Date.parse(NOW) - 1000,
		});
		expect(checkGate(state, upload, old).blocked[0]?.reason).toContain(
			"older than the draft_approval",
		);
		const fresh = facts(files, twoLines, {
			path: "exports/a.mp4",
			mtime_ms: Date.parse(NOW) + 1000,
		});
		expect(checkGate(state, upload, fresh).allowed).toBe(true);
	});
});

describe("a draft approval bound to one video file (#1903)", () => {
	const exp = gateRule("export");
	const upload = gateRule("publish.upload");
	if (!exp || !upload) throw new Error("gates missing");
	const C = "c".repeat(64);
	const D = "d".repeat(64);
	const LATER = { path: "renders/a.mp4", mtime_ms: Date.parse(NOW) + 1000 };
	const EARLIER = { path: "renders/a.mp4", mtime_ms: Date.parse(NOW) - 1000 };
	const video = { given: "/x/v.mp4", path: "v.mp4", sha256: C };
	/** No readable document: a file approval needs none. */
	const bare: StageFacts = {
		fileSha256: (path) => (path === "visual.md" ? B : null),
		scriptLines: null,
		draftSha256: null,
		newestExport: null,
	};
	const upFile = (
		sha256: string | null,
		completed: StageFacts["newestExport"] = null,
	) => ({ given: "/x/v.mp4", sha256, export: completed });
	const visual = () =>
		must(
			finishStage(
				emptyStageState(),
				"visual_check",
				[{ given: "visual.md", path: "visual.md", sha256: B }],
				bare,
				NOW,
			),
		);
	const approveFile = (state = visual()) =>
		must(
			approveStage(
				state,
				"draft_approval",
				"이 영상 올려요",
				bare,
				NOW,
				undefined,
				video,
			),
		);

	test("the gate that takes a file approval names a draft approval among its stages", () => {
		const named = GATES.filter((g) => g.file_approval);
		expect(named.map((g) => g.id)).toEqual(["publish.upload"]);
		for (const g of named) {
			expect(g.stages).toContain(g.file_approval as string);
			expect(STAGES.find((s) => s.id === g.file_approval)?.binds).toBe("draft");
		}
	});
	test("it records the file, no document hash, and reads back", () => {
		const state = approveFile();
		const r = state.stages.draft_approval;
		expect(r?.file).toEqual({ path: "v.mp4", sha256: C });
		expect(r?.draft_sha256).toBeUndefined();
		expect(must(parseStageState(serializeStageState(state)))).toEqual(state);
		const v = stageVerdict(state, "draft_approval", bare);
		expect(v.status).toBe("done");
		expect(v.reason).toContain("only for publishing that file");
	});
	test("a new approval and a restart keep the file in the history", () => {
		const f = facts({ "visual.md": B });
		const again = must(
			approveStage(approveFile(), "draft_approval", "내보내세요", f, NOW),
		);
		expect(again.stages.draft_approval?.file).toBeUndefined();
		expect(again.stages.draft_approval?.history?.[0]?.file).toEqual({
			path: "v.mp4",
			sha256: C,
		});
		const restarted = must(startStage(approveFile(), "draft_approval", NOW));
		expect(restarted.state.stages.draft_approval?.history?.[0]?.file).toEqual({
			path: "v.mp4",
			sha256: C,
		});
	});
	test.each([
		["no file", { ...video, sha256: null }, "draft_approval", "file_not_found"],
		["the script approval", video, "script_approval", "file_not_used"],
	])("approve is refused with %s", (_why, file, stage, code) => {
		expect(
			errorCode(
				approveStage(
					listenerChecked(facts({ "review_1.md": A })),
					stage,
					"네",
					bare,
					NOW,
					undefined,
					file,
				),
			),
		).toBe(code);
	});
	test.each([
		["a file without a hash", '"file":{"path":"v.mp4"}'],
		[
			"a file and a document hash",
			`"file":{"path":"v.mp4","sha256":"${C}"},"draft_sha256":"${D}"`,
		],
		[
			"a bad file in the history",
			'"history":[{"approved_at":"t","quote":"q","file":{"path":"v.mp4"}}]',
		],
	])("stages.json is refused with %s", (_why, fields) => {
		expect(
			errorCode(
				parseStageState(
					`{"schema":"fishcut.stages","version":1,"stages":{"draft_approval":{"status":"done",${fields}}}}`,
				),
			),
		).toBe("stages_invalid");
	});
	// d4c838608 (#1903): a manually approved video can be renamed before handoff.
	test("file approval follows the content across renames and stage state round trips", () => {
		for (let i = 0; i < 16; i++) {
			const sha256 = new Bun.CryptoHasher("sha256")
				.update(`synthetic video ${i}`)
				.digest("hex");
			const approved = must(
				approveStage(
					visual(),
					"draft_approval",
					"사용 승인",
					bare,
					NOW,
					undefined,
					{ ...video, sha256 },
				),
			);
			const reopened = must(parseStageState(serializeStageState(approved)));
			for (const name of ["original", "copy", "이름을 바꾼 영상"]) {
				const uploadFile = {
					...upFile(sha256),
					given: `/fixtures/${name}-${i}.mp4`,
				};
				expect(
					checkGate(reopened, upload, { ...bare, uploadFile }).allowed,
					uploadFile.given,
				).toBe(true);
			}
		}
	});

	test("the same bytes publish, whatever the exports are", () => {
		const v = checkGate(approveFile(), upload, {
			...bare,
			newestExport: EARLIER,
			uploadFile: upFile(C),
		});
		expect(v.blocked).toEqual([]);
		expect(v.allowed).toBe(true);
	});
	test.each([
		["other bytes", upFile(D, LATER), "the approval is for another file"],
		["no --file", undefined, "pass --file"],
		["a --file that is not a file", upFile(null), "is not a file"],
	])("it blocks %s", (_why, uploadFile, reason) => {
		const v = checkGate(approveFile(), upload, {
			...bare,
			newestExport: LATER,
			...(uploadFile ? { uploadFile } : {}),
		});
		expect(v.allowed).toBe(false);
		expect(v.blocked.map((b) => b.stage)).toEqual(["file"]);
		expect(v.blocked[0]?.reason).toContain(reason);
	});
	test("it still needs the visual check", () => {
		const v = checkGate(approveFile(emptyStageState()), upload, {
			...bare,
			uploadFile: upFile(C),
		});
		expect(v.blocked.map((b) => b.stage)).toEqual(["visual_check"]);
	});
	test("it never satisfies export", () => {
		const v = checkGate(approveFile(), exp, bare);
		expect(v.allowed).toBe(false);
		expect(v.blocked.map((b) => b.stage)).toEqual(["draft_approval"]);
		expect(v.blocked[0]?.reason).toContain("approves no export");
	});

	const f = facts({ "visual.md": B });
	const byDocument = () =>
		must(approveStage(visual(), "draft_approval", "내보내세요", f, NOW));
	test("a document approval allows a --file that is an export written after it", () => {
		const v = checkGate(byDocument(), upload, {
			...f,
			uploadFile: upFile(C, LATER),
		});
		expect(v.blocked).toEqual([]);
	});
	test.each([
		["an export older than the approval", upFile(C, EARLIER), "older than"],
		["a file that is no export", upFile(C), "completed exports"],
		["a --file that is not a file", upFile(null), "is not a file"],
	])(
		"a document approval blocks %s, with a fine newest export",
		(_why, uploadFile, reason) => {
			const v = checkGate(byDocument(), upload, {
				...f,
				newestExport: LATER,
				uploadFile,
			});
			expect(v.allowed).toBe(false);
			expect(v.blocked).toHaveLength(1);
			expect(v.blocked[0]?.reason).toContain(reason);
		},
	);
	test("without --file a document approval is judged on the newest export, as before", () => {
		const state = byDocument();
		expect(
			checkGate(state, upload, { ...f, newestExport: LATER }).allowed,
		).toBe(true);
		expect(
			checkGate(state, upload, { ...f, newestExport: EARLIER }).blocked,
		).toEqual([
			{
				stage: "export",
				reason: `the newest export renders/a.mp4 is older than the draft_approval (${NOW}); export again`,
			},
		]);
	});
});

describe("gateOfPositionals", () => {
	test.each([
		[["speech", "synthesize"], "speech.synthesize"],
		[["job", "speech.synthesize"], "speech.synthesize"],
		[["export"], "export"],
		[["job", "export.render"], "export"],
		[["publish", "upload", "youtube"], "publish.upload"],
		[["job", "publish.upload"], "publish.upload"],
		[["bundle", "export"], undefined],
		[["export-public", "/tmp/x"], undefined],
		[["speech", "align"], undefined],
		[["publish", "review", "youtube"], undefined],
		[["show"], undefined],
	])("%j -> %s", (positionals, gate) => {
		expect(gateOfPositionals(positionals)?.id).toBe(gate);
	});
});

describe("the research stages in front of the script approval", () => {
	const f = facts({ "review_1.md": A, "approved.txt": A });
	const listener = (state: StageState) =>
		must(
			finishStage(
				state,
				"script_listener_check",
				[{ given: "review_1.md", path: "review_1.md", sha256: A }],
				f,
				NOW,
			),
		);
	const done = (state: StageState, id: string, path: string) =>
		must(finishStage(state, id, [{ given: path, path, sha256: A }], f, NOW));
	test("the planning research needs the facts first", () => {
		expect(
			errorCode(
				finishStage(
					emptyStageState(),
					"plan_research",
					[{ given: "plan.md", path: "plan.md", sha256: A }],
					f,
					NOW,
				),
			),
		).toBe("stage_requires");
	});
	test("the hook and CTA research needs the planning research first", () => {
		const withFacts = done(emptyStageState(), "facts", "facts.md");
		expect(
			errorCode(
				finishStage(
					withFacts,
					"hook_cta_research",
					[{ given: "hook-cta.md", path: "hook-cta.md", sha256: A }],
					f,
					NOW,
				),
			),
		).toBe("stage_requires");
	});
	test("a script approval without the two research stages is refused", () => {
		const state = listener(emptyStageState());
		expect(
			errorCode(
				approveStage(
					state,
					"script_approval",
					"좋아요",
					f,
					NOW,
					file(APPROVED),
				),
			),
		).toBe("stage_requires");
	});
	test("a script approval with only the planning research is still refused", () => {
		let state = done(emptyStageState(), "facts", "facts.md");
		state = done(state, "plan_research", "plan.md");
		state = listener(state);
		expect(
			errorCode(
				approveStage(
					state,
					"script_approval",
					"좋아요",
					f,
					NOW,
					file(APPROVED),
				),
			),
		).toBe("stage_requires");
	});
	test("changing the planning note after the approval makes the approval stale", () => {
		const approved = approvedScript(f);
		const synth = gateRule("speech.synthesize");
		if (!synth) throw new Error("missing speech gate");
		expect(checkGate(approved, synth, f).allowed).toBe(true);
		const changed = facts({ "review_1.md": A, "plan.md": B });
		const v = checkGate(approved, synth, changed);
		expect(v.allowed).toBe(false);
		expect(v.blocked[0]?.reason).toContain("needs plan_research");
	});
});

// #2354: a stage's `what` names the CLI with `{cli}`; the reader fills it with the name its commands go by
describe("the CLI name in a stage hint", () => {
	const visual = STAGES.find((s) => s.id === "visual_check");
	const pending = [{ id: "visual_check", status: "pending" }] as StageVerdict[];

	test("no stage text is left with a placeholder, and the visual check names frames", () => {
		expect(visual?.what).toContain("`{cli} frames`");
		for (const s of STAGES)
			expect(stageWhat(s, "fishcut")).not.toContain("{cli}");
		expect(stageWhat(visual as (typeof STAGES)[number], "fishcut")).toContain(
			"`fishcut frames`",
		);
	});

	test("the hint uses the name the caller gives", () => {
		expect(nextStage(pending, "fishcut")?.hint).toContain("`fishcut frames`");
		expect(nextStage(pending, "bun apps/cli/main.ts")?.hint).toContain(
			"`bun apps/cli/main.ts frames`",
		);
	});
});
