// The screen asks a CapCut draft project's daemon which of the controls on screen it would refuse (#1534). These
// tests hold no list of refused settings: the fake daemon refuses or accepts placeholder commands the test makes up,
// and the store must pass on exactly what it was told. The real judgement is the daemon's (its own tests).
import { describe, expect, test } from "bun:test";
import { DRAFT_JUDGE_CASES } from "@fishcut/core/protocol";
import {
	DraftVerdicts,
	draftCaseKey,
	draftChecks,
	FIELD_LABELS,
	RETURN_GAP_MS,
	refusalReason,
	watchWindowReturns,
} from "../src/features/edit/index.ts";
import {
	type CommandJson,
	DaemonError,
	type DraftJudgeAnswer,
	type DraftVerdict,
} from "../src/shared/api/index.ts";

/** A placeholder command: the store never reads what it means. */
const cmd = (name: string): CommandJson[] => [
	{ type: "test.case", params: { name } },
];
const REFUSED: DraftVerdict = {
	refused: { code: "draft_unsupported", message: "refused by the fake daemon" },
	warnings: [],
};
const WRITTEN: DraftVerdict = { warnings: [] };

/** A fake daemon: answers with `verdictOf(name)` at `revision()`, and records each request's case names. */
function fakeDaemon(
	verdictOf: (name: string) => DraftVerdict,
	revision: () => number,
) {
	const asked: string[][] = [];
	const judge = async (
		_id: string,
		cases: { [key: string]: CommandJson[] },
	): Promise<DraftJudgeAnswer> => {
		const names = Object.values(cases).map((c) => nameOf(c));
		asked.push(names);
		return {
			revision: revision(),
			verdicts: Object.fromEntries(
				Object.entries(cases).map(([key, c]) => [key, verdictOf(nameOf(c))]),
			),
		};
	};
	return { asked, judge };
}

/** The made-up name a placeholder case carries. */
function nameOf(c: CommandJson[]): string {
	return String((c[0]?.params as { name?: string } | undefined)?.name);
}

const settle = () => new Promise((done) => setTimeout(done, 5));

describe("the draft verdicts of the controls on screen (#1534)", () => {
	test("not a draft project: no request at all, nothing dimmed", async () => {
		const d = fakeDaemon(
			() => REFUSED,
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(false, 1);
		v.want([cmd("a"), cmd("b")]);
		await settle();
		expect(d.asked).toEqual([]);
		expect(v.refusal(cmd("a"))).toBeNull();
	});

	test("a draft project: one request for every case on screen; each answer is the daemon's", async () => {
		const d = fakeDaemon(
			(n) => (n === "a" ? REFUSED : WRITTEN),
			() => 4,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 4);
		v.want([cmd("a")]);
		v.want([cmd("b"), cmd("a")]);
		await settle();
		expect(d.asked.length).toBe(1);
		expect(d.asked[0]?.sort()).toEqual(["a", "b"]);
		expect(v.refusal(cmd("a"))).toEqual({
			code: "draft_unsupported",
			reason: "refused by the fake daemon",
		});
		expect(v.refusal(cmd("b"))).toBeNull();
	});

	test("an answer for another revision than the mirror's dims nothing", async () => {
		const d = fakeDaemon(
			() => REFUSED,
			() => 5,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 4);
		v.want([cmd("a")]);
		await settle();
		expect(d.asked.length).toBe(1);
		expect(v.refusal(cmd("a"))).toBeNull();
	});

	test("fail open: an error or a non-200 dims nothing", async () => {
		const v = new DraftVerdicts("p1", {
			debounceMs: 0,
			judge: async () => {
				throw new Error("409 not_a_draft_project");
			},
		});
		v.follow(true, 1);
		v.want([cmd("a")]);
		await settle();
		expect(v.refusal(cmd("a"))).toBeNull();
	});

	test("a new revision drops the answers and asks again for what is on screen; a control that left is not asked", async () => {
		let rev = 1;
		let refuse = true;
		const d = fakeDaemon(
			() => (refuse ? REFUSED : WRITTEN),
			() => rev,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want([cmd("a")]);
		const leave = v.want([cmd("b")]);
		await settle();
		expect(v.refusal(cmd("a"))).not.toBeNull();
		leave();
		rev = 2;
		refuse = false;
		v.follow(true, 2);
		expect(v.refusal(cmd("a"))).toBeNull();
		await settle();
		expect(d.asked.at(-1)).toEqual(["a"]);
		expect(v.refusal(cmd("a"))).toBeNull();
	});

	test("selection changes within the debounce make one request", async () => {
		const d = fakeDaemon(
			() => WRITTEN,
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 20, judge: d.judge });
		v.follow(true, 1);
		for (const n of ["a", "b", "c"]) v.want([cmd(n)])();
		v.want([cmd("d")]);
		await new Promise((done) => setTimeout(done, 40));
		expect(d.asked).toEqual([["d"]]);
	});

	test(`more cases than one request takes go in requests of ${DRAFT_JUDGE_CASES}`, async () => {
		const d = fakeDaemon(
			() => WRITTEN,
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want(
			Array.from({ length: DRAFT_JUDGE_CASES + 1 }, (_, i) => cmd(`c${i}`)),
		);
		await settle();
		expect(d.asked.map((a) => a.length)).toEqual([DRAFT_JUDGE_CASES, 1]);
	});

	test("a refused control's handler sends nothing and puts the reason in the warning band", async () => {
		const d = fakeDaemon(
			(n) => (n === "a" ? REFUSED : WRITTEN),
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want([cmd("a"), cmd("b")]);
		await settle();
		const band: string[] = [];
		const checks = draftChecks(
			v,
			{ refuse: (r) => void band.push(r.reason) },
			{ press: cmd("a"), other: cmd("b"), none: null },
		);
		expect(checks.blocked("press")).toBe(true);
		expect(band).toEqual(["refused by the fake daemon"]);
		expect(checks.blocked("other")).toBe(false);
		expect(checks.blocked("none")).toBe(false);
		expect(band.length).toBe(1);
	});

	test("the reason: a Korean sentence from the refused values' screen names, else the daemon's message", () => {
		const [field, label] = Object.entries(FIELD_LABELS)[0] as [string, string];
		const named = refusalReason({
			code: "draft_unsupported",
			message: "english",
			fields: [{ owner: "segment", id: "s1", field }],
		});
		expect(named).toContain(label);
		expect(named).toContain("초안 프로젝트");
		// a refused keyframe column says so: the plain value may still be written
		const keyed = refusalReason({
			code: "draft_unsupported",
			message: "english",
			fields: [{ owner: "segment", id: "s1", field, keyframes: true }],
		});
		expect(keyed).toContain(`${label} 키프레임`);
		expect(
			refusalReason({
				code: "draft_unsupported",
				message: "english",
				fields: [
					{ owner: "segment", id: "s1", field },
					{ owner: "track", id: "t1", field: "no-screen-name" },
				],
			}),
		).toBe("english");
		expect(
			refusalReason({ code: "draft_unsupported", message: "english" }),
		).toBe("english");
	});

	test("the case key is the commands themselves", () => {
		expect(draftCaseKey(cmd("a"))).toBe(draftCaseKey(cmd("a")));
		expect(draftCaseKey(cmd("a"))).not.toBe(draftCaseKey(cmd("b")));
	});
});

describe("a request that ends after the revision moved (#1534)", () => {
	test("a failed chunk of the old revision does not keep the new revision's cases from being asked", async () => {
		let revision = 1;
		let fail: (() => void) | undefined;
		const asked: number[] = [];
		const judge = (
			_id: string,
			cases: { [key: string]: CommandJson[] },
		): Promise<DraftJudgeAnswer> => {
			asked.push(Object.keys(cases).length);
			// the first request (the old revision's first chunk) hangs, then fails as a 409 revision_changed does
			if (asked.length === 1)
				return new Promise((_, reject) => {
					fail = () => reject(new Error("revision_changed"));
				});
			return Promise.resolve({
				revision,
				verdicts: Object.fromEntries(
					Object.keys(cases).map((key) => [key, REFUSED]),
				),
			});
		};
		const v = new DraftVerdicts("p1", { debounceMs: 20, judge });
		v.follow(true, 1);
		const names = Array.from(
			{ length: DRAFT_JUDGE_CASES + 3 },
			(_, i) => `c${i}`,
		);
		v.want(names.map(cmd));
		await new Promise((done) => setTimeout(done, 40));
		expect(asked).toEqual([DRAFT_JUDGE_CASES]);
		// an edit commits: the mirror follows the new revision, then the old request fails
		revision = 2;
		v.follow(true, 2);
		fail?.();
		await new Promise((done) => setTimeout(done, 80));
		// every case is answered at the new revision, the last chunk's too
		for (const name of names) expect(v.refusal(cmd(name))).not.toBeNull();
	});
});

describe("a request that the daemon ended because it wrote the draft (#1534)", () => {
	test("409 revision_changed at the same revision: the cases are asked once more", async () => {
		let calls = 0;
		const judge = async (
			_id: string,
			cases: { [key: string]: CommandJson[] },
		): Promise<DraftJudgeAnswer> => {
			calls++;
			if (calls === 1)
				throw new DaemonError(409, {
					code: "revision_changed",
					message:
						"the project or its draft changed while its edits were judged",
					retryable: true,
					next_command: null,
					next_argv: null,
				});
			return {
				revision: 1,
				verdicts: Object.fromEntries(
					Object.keys(cases).map((key) => [key, REFUSED]),
				),
			};
		};
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge });
		v.follow(true, 1);
		v.want([cmd("a")]);
		await settle();
		await settle();
		expect(calls).toBe(2);
		expect(v.refusal(cmd("a"))).not.toBeNull();
	});
});

describe("an old answer never holds an edit back (#1534)", () => {
	// 01b31c538 (#1534): writes and reconnects invalidate in-flight decisions even at the same revision, in any reply order.
	test("only the latest draft judgment can change the control in every order of three replies", async () => {
		for (const first of [0, 1, 2]) {
			for (const second of [0, 1, 2].filter((i) => i !== first)) {
				for (const latestRefuses of [false, true]) {
					const replies: (() => void)[] = [];
					let ready: () => void = () => {};
					const entered = () =>
						new Promise<void>((resolve) => {
							ready = resolve;
						});
					const v = new DraftVerdicts("p", {
						debounceMs: 0,
						judge: async (_id, cases) => {
							const index = replies.length;
							await new Promise<void>((resolve) => {
								replies.push(resolve);
								ready();
							});
							const refused = index === 2 ? latestRefuses : !latestRefuses;
							return {
								revision: 1,
								verdicts: Object.fromEntries(
									Object.keys(cases).map((key) => [
										key,
										refused ? REFUSED : WRITTEN,
									]),
								),
							};
						},
					});
					try {
						const initial = entered();
						v.follow(true, 1);
						v.want([cmd("a")]);
						await initial;
						for (let i = 0; i < 2; i++) {
							const next = entered();
							v.invalidate();
							await next;
						}
						let latestSeen = false;
						for (const index of [first, second, 3 - first - second]) {
							replies[index]?.();
							await settle();
							latestSeen ||= index === 2;
							expect(v.refusal(cmd("a")) !== null).toBe(
								latestSeen && latestRefuses,
							);
						}
					} finally {
						v.stop();
					}
				}
			}
		}
	});

	test("a write of the draft without a new revision, or a reconnect: the answers go and are asked again", async () => {
		let refuse = true;
		const d = fakeDaemon(
			() => (refuse ? REFUSED : WRITTEN),
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want([cmd("a")]);
		await settle();
		expect(v.refusal(cmd("a"))?.code).toBe("draft_unsupported");
		// the draft was written by a waiting job's result: same revision, another draft
		refuse = false;
		v.invalidate();
		expect(v.refusal(cmd("a"))).toBeNull();
		await settle();
		expect(d.asked).toEqual([["a"], ["a"]]);
		expect(v.refusal(cmd("a"))).toBeNull();
	});

	test("an answer to a request asked before the answers were dropped sets nothing", async () => {
		let release: () => void = () => {};
		const asked: string[][] = [];
		const judge = async (
			_id: string,
			cases: { [key: string]: CommandJson[] },
		): Promise<DraftJudgeAnswer> => {
			asked.push(Object.values(cases).map(nameOf));
			// the first request (before the drop) answers "refused", late; the one after it "written"
			const first = asked.length === 1;
			if (first) await new Promise<void>((r) => (release = r));
			return {
				revision: 1,
				verdicts: Object.fromEntries(
					Object.keys(cases).map((k) => [k, first ? REFUSED : WRITTEN]),
				),
			};
		};
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge });
		v.follow(true, 1);
		v.want([cmd("a")]);
		await settle();
		v.invalidate();
		await settle();
		release();
		await settle();
		expect(asked).toEqual([["a"], ["a"]]);
		expect(v.refusal(cmd("a"))).toBeNull();
	});
});

/** A 409 the daemon answers for a whole judge request. */
const whole = (code: string) =>
	new DaemonError(409, {
		code,
		message: `the fake daemon refused the request: ${code}`,
		retryable: false,
		next_command: null,
		next_argv: null,
	});

/** A fake daemon whose request for any case named in `failOn` throws `failure()`; the rest answer `verdictOf`. */
function failingDaemon(
	verdictOf: (name: string) => DraftVerdict,
	failOn: Set<string>,
	failure: () => Error,
) {
	const asked: string[][] = [];
	const judge = async (
		_id: string,
		cases: { [key: string]: CommandJson[] },
	): Promise<DraftJudgeAnswer> => {
		const names = Object.values(cases).map(nameOf);
		asked.push(names);
		if (names.some((n) => failOn.has(n))) throw failure();
		return {
			revision: 1,
			verdicts: Object.fromEntries(
				Object.entries(cases).map(([key, c]) => [key, verdictOf(nameOf(c))]),
			),
		};
	};
	return { asked, judge };
}

describe("a judge request the daemon refuses as a whole with the draft's own state (#1534)", () => {
	for (const code of ["draft_changed", "draft_missing", "draft_refused"]) {
		test(`${code}: every answer goes, nothing is dimmed or asked until invalidate()`, async () => {
			const failOn = new Set(["b"]);
			const d = failingDaemon(
				() => REFUSED,
				failOn,
				() => whole(code),
			);
			const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
			v.follow(true, 1);
			v.want([cmd("a")]);
			await settle();
			expect(v.refusal(cmd("a"))?.code).toBe("draft_unsupported");
			v.want([cmd("b")]);
			await settle();
			expect(d.asked).toEqual([["a"], ["b"]]);
			expect(v.refusal(cmd("a"))).toBeNull();
			expect(v.refusal(cmd("b"))).toBeNull();
			// a control that comes on screen now is not asked: the draft's state answers it already
			v.want([cmd("c")]);
			await settle();
			expect(d.asked).toEqual([["a"], ["b"]]);
			expect(v.refusal(cmd("c"))).toBeNull();
			// the draft was imported again (a draft write or a reconnect): everything on screen is asked again
			failOn.clear();
			v.invalidate();
			await settle();
			expect(d.asked[2]?.sort()).toEqual(["a", "b", "c"]);
			expect(v.refusal(cmd("a"))?.code).toBe("draft_unsupported");
		});
	}

	test("a new revision ends it too", async () => {
		const failOn = new Set(["a"]);
		const d = failingDaemon(
			() => REFUSED,
			failOn,
			() => whole("draft_changed"),
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want([cmd("a")]);
		await settle();
		expect(d.asked).toEqual([["a"]]);
		failOn.clear();
		v.follow(true, 2);
		await settle();
		expect(d.asked).toEqual([["a"], ["a"]]);
	});

	test("not revision_changed, not a network error: the answers already held stay", async () => {
		for (const failure of [
			() => whole("revision_changed"),
			() => new TypeError("fetch failed"),
		]) {
			const d = failingDaemon(() => REFUSED, new Set(["b"]), failure);
			const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
			v.follow(true, 1);
			v.want([cmd("a")]);
			await settle();
			v.want([cmd("b")]);
			await settle();
			await settle();
			expect(v.refusal(cmd("a"))?.code).toBe("draft_unsupported");
			expect(v.refusal(cmd("b"))).toBeNull();
			// still asking: a control that comes on screen is judged
			v.want([cmd("c")]);
			await settle();
			expect(v.refusal(cmd("c"))?.code).toBe("draft_unsupported");
		}
	});
});

describe("back from CapCut: the window's return drops the answers (#1534)", () => {
	// #1534 (1432d0458): a burst of window-return events can refresh once per interval,
	// and the next accepted refresh must expose the latest verdict for every field.
	test("generated focus and visibility bursts refresh the current field set at interval boundaries", async () => {
		const names = ["first", "second", "third"];
		let denied = 0;
		const d = fakeDaemon(
			(name) => (denied & (1 << names.indexOf(name)) ? REFUSED : WRITTEN),
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want(names.map(cmd));
		await settle();
		let latestMask = 0;
		let last = -Infinity;
		let requests = d.asked.length;
		const gap = RETURN_GAP_MS;
		const times = [0, 1, gap - 1, gap, gap + 1, gap * 2 - 1, gap * 2, gap * 4];
		for (const [i, t] of times.entries()) {
			denied = (i + 1) % 8;
			v.returned(t);
			await settle();
			if (t - last >= gap) {
				latestMask = denied;
				last = t;
				requests++;
			}
			expect(d.asked).toHaveLength(requests);
			for (const [index, name] of names.entries())
				expect(Boolean(v.refusal(cmd(name)))).toBe(
					Boolean(latestMask & (1 << index)),
				);
		}
	});
	test(`returned() asks again, at most once in ${RETURN_GAP_MS} ms`, async () => {
		let refuse = true;
		const d = fakeDaemon(
			() => (refuse ? REFUSED : WRITTEN),
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want([cmd("a")]);
		await settle();
		expect(v.refusal(cmd("a"))?.code).toBe("draft_unsupported");
		// the person downloaded the font in CapCut and came back
		refuse = false;
		v.returned(10_000);
		expect(v.refusal(cmd("a"))).toBeNull();
		await settle();
		expect(d.asked).toEqual([["a"], ["a"]]);
		// focus and visibility of the same return, or a quick switch back and forth: no new request
		refuse = true;
		v.returned(10_000 + RETURN_GAP_MS - 1);
		await settle();
		expect(d.asked).toHaveLength(2);
		expect(v.refusal(cmd("a"))).toBeNull();
		v.returned(10_000 + RETURN_GAP_MS);
		await settle();
		expect(d.asked).toHaveLength(3);
		expect(v.refusal(cmd("a"))?.code).toBe("draft_unsupported");
	});

	test("a returned() also ends a whole-request refusal", async () => {
		const failOn = new Set(["a"]);
		const d = failingDaemon(
			() => REFUSED,
			failOn,
			() => whole("draft_changed"),
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(true, 1);
		v.want([cmd("a")]);
		await settle();
		failOn.clear();
		v.returned(0);
		await settle();
		expect(d.asked).toEqual([["a"], ["a"]]);
		expect(v.refusal(cmd("a"))?.code).toBe("draft_unsupported");
	});

	test("not a draft project: a return asks nothing and changes nothing", async () => {
		const d = fakeDaemon(
			() => REFUSED,
			() => 1,
		);
		const v = new DraftVerdicts("p1", { debounceMs: 0, judge: d.judge });
		v.follow(false, 1);
		v.want([cmd("a")]);
		const changes = v.store.get();
		v.returned(10_000);
		await settle();
		expect(d.asked).toEqual([]);
		expect(v.store.get()).toBe(changes);
	});

	test("watchWindowReturns: a focus or a visible visibilitychange calls returned(); hidden and after stop do not", () => {
		const win = new EventTarget();
		const doc = Object.assign(new EventTarget(), {
			visibilityState: "visible" as DocumentVisibilityState,
		});
		let calls = 0;
		const stop = watchWindowReturns({ returned: () => calls++ }, win, doc);
		win.dispatchEvent(new Event("focus"));
		expect(calls).toBe(1);
		doc.visibilityState = "hidden";
		doc.dispatchEvent(new Event("visibilitychange"));
		expect(calls).toBe(1);
		doc.visibilityState = "visible";
		doc.dispatchEvent(new Event("visibilitychange"));
		expect(calls).toBe(2);
		stop();
		win.dispatchEvent(new Event("focus"));
		doc.dispatchEvent(new Event("visibilitychange"));
		expect(calls).toBe(2);
	});
});
