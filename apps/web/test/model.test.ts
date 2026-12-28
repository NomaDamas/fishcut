// Unit tests of the shell's view models: the playhead clock, timeline geometry, time display and routes.
import { describe, expect, spyOn, test } from "bun:test";
import { parseRoute, routeHash } from "../src/app/router.ts";
import { ExportVideo } from "../src/features/export-video/model/export-video.ts";
import { type Clock, Playback } from "../src/features/playback/index.ts";
import { daemon, type JobRecord } from "../src/shared/api/index.ts";
import {
	keyBelongsToField,
	setKeyboardNavigation,
} from "../src/shared/lib/keys.ts";
import { formatSeconds, formatTime } from "../src/shared/lib/time.ts";
import {
	rulerEndUs,
	TAIL_ROOM,
	tickLabel,
	tickStepUs,
	timeToX,
	xToTime,
} from "../src/widgets/timeline/lib/scale.ts";

/** A clock the test moves by hand; frame callbacks run on `tick`. */
function fakeClock() {
	let now = 0;
	let next = 1;
	const pending = new Map<number, () => void>();
	const clock: Clock = {
		now: () => now,
		frame: (cb) => {
			pending.set(next, cb);
			return next++;
		},
		cancel: (h) => pending.delete(h),
	};
	return {
		clock,
		tick(ms: number) {
			now += ms;
			const due = [...pending.values()];
			pending.clear();
			for (const cb of due) cb();
		},
		pending: () => pending.size,
	};
}

describe("playback", () => {
	test("plays in wall time, pauses where it is, seeks while playing", () => {
		const f = fakeClock();
		const p = new Playback(f.clock);
		p.setDuration(2_000_000);
		p.play();
		f.tick(16);
		f.tick(500);
		expect(p.state).toEqual({
			playing: true,
			preparing: false,
			time_us: 516_000,
			duration_us: 2_000_000,
			scrub_us: null,
			end_us: 2_000_000,
			past_us: 0,
			quiet: false,
		});
		p.seek(1_000_000);
		f.tick(100);
		expect(p.state.time_us).toBe(1_100_000);
		f.tick(50);
		p.pause();
		expect(p.state).toMatchObject({ playing: false, time_us: 1_150_000 });
		expect(f.pending()).toBe(0);
		f.tick(1000);
		expect(p.state.time_us).toBe(1_150_000);
	});

	test("stops on the end, and play from the end starts over", () => {
		const f = fakeClock();
		const p = new Playback(f.clock);
		p.setDuration(1_000_000);
		p.seek(900_000);
		p.play();
		f.tick(500);
		expect(p.state).toMatchObject({ playing: false, time_us: 1_000_000 });
		p.play();
		expect(p.state).toMatchObject({ playing: true, time_us: 0 });
	});

	test("cold play anchors after preparation; seek and cancel invalidate pending starts", async () => {
		const f = fakeClock();
		const p = new Playback(f.clock);
		p.setDuration(1000000);
		const waits: { time: number; signal: AbortSignal; resolve: () => void }[] =
			[];
		p.setPreparation(
			(time, signal) =>
				new Promise((resolve) => waits.push({ time, signal, resolve })),
		);
		p.play();
		f.tick(1300);
		expect(p.state).toMatchObject({
			time_us: 0,
			playing: false,
			preparing: true,
		});
		p.seek(400000);
		expect(waits[0]?.signal.aborted).toBe(true);
		p.toggle();
		for (const wait of waits) wait.resolve();
		await Promise.resolve();
		expect(p.state).toMatchObject({
			time_us: 400000,
			playing: false,
			preparing: false,
		});
		p.play();
		waits.at(-1)?.resolve();
		await Promise.resolve();
		f.tick(100);
		expect(p.state).toMatchObject({ time_us: 500000, playing: true });
	});
	test("seek clamps to the document and an empty document does not play", () => {
		const p = new Playback(fakeClock().clock);
		p.play();
		expect(p.state.playing).toBe(false);
		p.setDuration(1_000_000);
		p.seek(-5);
		expect(p.state.time_us).toBe(0);
		p.seek(9_000_000);
		expect(p.state.time_us).toBe(1_000_000);
		p.setDuration(400_000);
		expect(p.state.time_us).toBe(400_000);
	});
});

describe("timeline geometry", () => {
	test("time and x convert both ways", () => {
		expect(timeToX(1_500_000, 160)).toBe(240);
		expect(xToTime(240, 160)).toBe(1_500_000);
		expect(xToTime(-3, 160)).toBe(0);
	});

	test("ticks stay at least 64 px apart", () => {
		expect(tickStepUs(160)).toBe(500_000);
		expect(tickStepUs(1000)).toBe(100_000);
		expect(tickStepUs(10)).toBe(10_000_000);
	});

	test("ruler labels: m:ss from a one second step, seconds with a tenth under it (#1747)", () => {
		// a step of a second or more
		expect(tickLabel(0, 1_000_000)).toBe("0:00");
		expect(tickLabel(5_000_000, 5_000_000)).toBe("0:05");
		expect(tickLabel(10_000_000, 5_000_000)).toBe("0:10");
		expect(tickLabel(90_000_000, 30_000_000)).toBe("1:30");
		expect(tickLabel(600_000_000, 60_000_000)).toBe("10:00");
		// under a second: a tenth of a second, and m:ss.s past a minute
		expect(tickLabel(1_500_000, 500_000)).toBe("1.5s");
		expect(tickLabel(0, 100_000)).toBe("0.0s");
		expect(tickLabel(60_500_000, 500_000)).toBe("1:00.5");
		expect(tickLabel(119_900_000, 100_000)).toBe("1:59.9");
	});

	test("the ruler runs to the edge of the view when the segments end before it", () => {
		// 2 s at 160 px/s: the lanes end 320 px + the room; a 1500 px view is longer
		expect(rulerEndUs(2_000_000, 160, 1500)).toBe(xToTime(1500, 160));
		// a long project: the room after the end, past a narrow view
		expect(rulerEndUs(60_000_000, 160, 800)).toBe(
			60_000_000 + xToTime(TAIL_ROOM, 160),
		);
	});
});

describe("Space on a focused control (#1852)", () => {
	/**
	 * A stand-in for a focused element with the three things the rule reads: its tag, role and type, whether the
	 * whether the keyboard walked to it (`visible`: the last move of the focus was a Tab), and whether it sits inside a timeline cell. `matches` knows the simple
	 * selectors keys.ts uses.
	 */
	const control = (
		tagName: string,
		o: {
			role?: string;
			type?: string;
			href?: boolean;
			visible: boolean;
			inCell?: boolean;
		},
	) => {
		const one = (sel: string): boolean => {
			const role = /^\[role="([^"]+)"\]$/.exec(sel);
			if (role) return o.role === role[1];
			const input = /^input\[type="([^"]+)"\]$/.exec(sel);
			if (input) return tagName === "INPUT" && o.type === input[1];
			if (sel === "a[href]") return tagName === "A" && !!o.href;
			return tagName.toLowerCase() === sel;
		};
		return {
			keyboard: o.visible,
			tagName,
			isContentEditable: false,
			getAttribute: (name: string) =>
				name === "role"
					? (o.role ?? null)
					: name === "type"
						? (o.type ?? null)
						: null,
			matches: (sel: string) => sel.split(", ").some(one),
			closest: (sel: string) =>
				sel === '[role="gridcell"]' && (o.inCell || o.role === "gridcell")
					? {}
					: null,
		} as unknown as EventTarget;
	};
	const space = (target: EventTarget) => {
		setKeyboardNavigation(
			(target as unknown as { keyboard: boolean }).keyboard,
		);
		const taken = keyBelongsToField({ key: " ", target });
		setKeyboardNavigation(false);
		return taken;
	};

	test("a button the keyboard walked to keeps Space, one the mouse pressed does not", () => {
		expect(space(control("BUTTON", { visible: true }))).toBe(true);
		expect(space(control("BUTTON", { visible: false }))).toBe(false);
	});

	test("links, summaries, checkboxes, radios, switches, options and menu items are pressed by Space too", () => {
		expect(space(control("A", { href: true, visible: true }))).toBe(true);
		expect(space(control("SUMMARY", { visible: true }))).toBe(true);
		expect(space(control("INPUT", { type: "checkbox", visible: true }))).toBe(
			true,
		);
		expect(space(control("INPUT", { type: "radio", visible: true }))).toBe(
			true,
		);
		for (const role of [
			"button",
			"checkbox",
			"radio",
			"switch",
			"option",
			"menuitem",
		])
			expect(space(control("SPAN", { role, visible: true }))).toBe(true);
		// the same after a click: Space plays
		expect(space(control("INPUT", { type: "checkbox", visible: false }))).toBe(
			false,
		);
		expect(space(control("SPAN", { role: "switch", visible: false }))).toBe(
			false,
		);
		// a link without a target is not a control
		expect(space(control("A", { visible: true }))).toBe(false);
	});

	test("the timeline's cells, its playhead and the tabs keep Space for play and pause", () => {
		// a clip is a <button role=gridcell>
		expect(space(control("BUTTON", { role: "gridcell", visible: true }))).toBe(
			false,
		);
		// a control inside a clip (a handle, a keyframe mark)
		expect(space(control("BUTTON", { inCell: true, visible: true }))).toBe(
			false,
		);
		expect(space(control("BUTTON", { role: "rowheader", visible: true }))).toBe(
			false,
		);
		expect(space(control("DIV", { role: "slider", visible: true }))).toBe(
			false,
		);
		expect(space(control("BUTTON", { role: "tab", visible: true }))).toBe(
			false,
		);
	});

	test("only Space is taken: other keys still reach the editor", () => {
		const b = control("BUTTON", { visible: true });
		setKeyboardNavigation(true);
		for (const k of ["s", "Backspace", "z", "ArrowLeft", "Enter"])
			expect(keyBelongsToField({ key: k, target: b })).toBe(false);
		setKeyboardNavigation(false);
	});

	test("a field keeps Space whatever else holds", () => {
		expect(space(control("TEXTAREA", { visible: false }))).toBe(true);
	});
});

describe("display and routes", () => {
	test("time display", () => {
		expect(formatTime(83_456_000)).toBe("01:23.45");
		expect(formatTime(-1)).toBe("00:00.00");
		expect(formatSeconds(1_500_000)).toBe("1.5s");
	});

	test("routes round-trip", () => {
		expect(parseRoute("")).toEqual({ page: "home" });
		expect(parseRoute("#/videos")).toEqual({ page: "videos" });
		expect(routeHash({ page: "videos" })).toBe("#/videos");
		expect(routeHash({ page: "home" })).toBe("#/");
		expect(parseRoute("#/p/a%2Fb")).toEqual({
			page: "editor",
			projectId: "a/b",
		});
		expect(routeHash({ page: "editor", projectId: "a/b" })).toBe("#/p/a%2Fb");
	});
});

describe("which keys a field keeps (#1001)", () => {
	/** A stand-in for a focused element: only what keyBelongsToField reads. */
	const el = (
		tagName: string,
		type?: string,
		editable = false,
		role?: string,
	) =>
		({
			tagName,
			isContentEditable: editable,
			getAttribute: (name: string) =>
				name === "type"
					? (type ?? null)
					: name === "role"
						? (role ?? null)
						: null,
		}) as unknown as EventTarget;
	const key = (k: string, target: EventTarget | null, isComposing = false) =>
		keyBelongsToField({ key: k, target, isComposing });

	test("text-like fields, textareas, selects and editable elements keep every key", () => {
		for (const t of [
			el("INPUT"),
			el("INPUT", "text"),
			el("INPUT", "number"),
			el("TEXTAREA"),
			el("SELECT"),
			el("DIV", undefined, true),
		])
			for (const k of [" ", "Backspace", "s", "z", "ArrowLeft"])
				expect(key(k, t)).toBe(true);
	});

	test("a slider keeps only its own keys; buttons and the page keep none", () => {
		const range = el("INPUT", "range");
		expect(key("ArrowRight", range)).toBe(true);
		expect(key("Home", range)).toBe(true);
		expect(key(" ", range)).toBe(false);
		expect(key("Backspace", range)).toBe(false);
		expect(key(" ", el("BUTTON"))).toBe(false);
		expect(key("ArrowLeft", el("BODY"))).toBe(false);
		expect(key("s", null)).toBe(false);
	});

	test("a listbox (the review list, #766) keeps its moving keys and leaves the rest", () => {
		const list = el("DIV", undefined, false, "listbox");
		for (const k of ["ArrowUp", "ArrowDown", "Home", "End"])
			expect(key(k, list)).toBe(true);
		expect(key(" ", list)).toBe(false);
		expect(key("z", list)).toBe(false);
		// a row inside the listbox (focused by a click) keeps them too
		const row = {
			tagName: "DIV",
			isContentEditable: false,
			getAttribute: () => null,
			closest: (sel: string) => (sel === '[role="listbox"]' ? {} : null),
		} as unknown as EventTarget;
		expect(key("ArrowDown", row)).toBe(true);
		expect(key("Delete", row)).toBe(false);
	});

	test("a tab (the tool tabs, the inspector's tabs, #1234) keeps its moving keys, so they never nudge a picture", () => {
		const tab = {
			tagName: "BUTTON",
			isContentEditable: false,
			getAttribute: () => "tab",
			closest: (sel: string) => (sel === '[role="tablist"]' ? {} : null),
		} as unknown as EventTarget;
		for (const k of [
			"ArrowLeft",
			"ArrowRight",
			"ArrowUp",
			"ArrowDown",
			"Home",
			"End",
		])
			expect(key(k, tab)).toBe(true);
		expect(key(" ", tab)).toBe(false);
		expect(key("z", tab)).toBe(false);
	});

	test("a radio of a radio group (Radio, #1234: a span, not an <input>) keeps its moving keys", () => {
		const radio = {
			tagName: "SPAN",
			isContentEditable: false,
			getAttribute: () => "radio",
			closest: (sel: string) => (sel === '[role="radiogroup"]' ? {} : null),
		} as unknown as EventTarget;
		for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"])
			expect(key(k, radio)).toBe(true);
		expect(key(" ", radio)).toBe(false);
		expect(key("Delete", radio)).toBe(false);
	});

	test("a pane's splitter (Resizer, #1663) keeps its moving keys, so they never step the playhead or nudge a picture", () => {
		const splitter = el("DIV", undefined, false, "separator");
		for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"])
			expect(key(k, splitter)).toBe(true);
		expect(key(" ", splitter)).toBe(false);
		expect(key("Delete", splitter)).toBe(false);
		expect(key("s", splitter)).toBe(false);
	});

	test("an item of an open menu (the timeline menu, #1168) keeps every key, so its arrows never nudge", () => {
		const item = {
			tagName: "BUTTON",
			isContentEditable: false,
			getAttribute: () => "menuitem",
			closest: (sel: string) =>
				sel.split(/,\s*/).includes('[role="menu"]') ? {} : null,
		} as unknown as EventTarget;
		for (const k of ["ArrowDown", "ArrowLeft", "Enter", " ", "v", "Escape"])
			expect(key(k, item)).toBe(true);
	});
	test("a key pressed in a modal dialog is never an editor shortcut", () => {
		const inDialog = {
			tagName: "BUTTON",
			isContentEditable: false,
			getAttribute: () => null,
			closest: (sel: string) => (sel === '[aria-modal="true"]' ? {} : null),
		} as unknown as EventTarget;
		for (const k of [" ", "Backspace", "Delete", "z", "ArrowLeft", "s"])
			expect(key(k, inDialog)).toBe(true);
	});

	// V1 57ba276ab, retained by #1126: every keyboard path that starts inside a modal belongs to that modal.
	test("modal controls keep editing and transport keys for each kind of focused element", () => {
		const keys = [
			..."abcdefghijklmnopqrstuvwxyz",
			"ArrowLeft",
			"ArrowRight",
			"Backspace",
			"Delete",
			" ",
			"Enter",
			"Escape",
			"Home",
			"End",
		];
		for (const tagName of ["BUTTON", "DIV", "INPUT", "SPAN", "TEXTAREA"]) {
			const target = {
				tagName,
				isContentEditable: false,
				getAttribute: () => null,
				closest: (selector: string) =>
					selector === '[aria-modal="true"]' ? {} : null,
			} as unknown as EventTarget;
			for (const k of keys)
				expect(key(k, target), `${tagName} ${k}`).toBe(true);
		}
	});

	// ae75a1fb4: the editor must leave every edit shortcut to the IME while a Korean composition is in progress.
	test("during IME composition editing keys belong to the composer across focused target types", () => {
		for (const target of [
			null,
			el("BODY"),
			el("BUTTON"),
			el("INPUT", "text"),
			el("INPUT", "range"),
			el("TEXTAREA"),
			el("DIV", undefined, true),
		]) {
			for (const stroke of [
				" ",
				"s",
				"S",
				"ㄴ",
				"Delete",
				"Backspace",
				"ArrowLeft",
				"ArrowRight",
				"ArrowUp",
				"ArrowDown",
				"Escape",
				"Enter",
				"z",
			]) {
				expect(key(stroke, target, true), stroke).toBe(true);
			}
		}
	});
});

describe("the export band after an edit (#1001)", () => {
	const state = (
		status: "idle" | "running" | "done" | "failed" | "canceled",
	) => ({
		status,
		progress: status === "done" ? 1 : 0.3,
		message: null,
		file: status === "done" ? "/tmp/a.mp4" : null,
		audioFile: null,
		error: status === "failed" ? "render_failed: x" : null,
		jobId: "j",
	});

	test("an edit clears a failure or a stopped export; a finished file and a running export stay", () => {
		const e = new ExportVideo("p");
		for (const s of ["failed", "canceled"] as const) {
			e.store.set(state(s));
			e.documentChanged();
			expect(e.store.get().status).toBe("idle");
		}
		for (const s of ["done", "running"] as const) {
			e.store.set(state(s));
			e.documentChanged();
			expect(e.store.get().status).toBe(s);
		}
	});

	test.each([
		{ first: "poll failure", restart: false },
		{ first: "cancel reply", restart: false },
		{ first: "poll failure", restart: true },
		{ first: "cancel reply", restart: true },
	])(
		"an outstanding Stop and poll settle ($first first, another export started: $restart)",
		async ({ first, restart }) => {
			const active: JobRecord = {
				id: "first",
				type: "export.render",
				project_id: "p",
				status: "running",
				progress: 0,
				message: null,
				result: null,
				error: null,
			};
			const next: JobRecord = {
				...active,
				id: "second",
				status: "done",
				result: { file: "/second.mp4" },
			};
			const start = spyOn(daemon, "startJob")
				.mockResolvedValueOnce(active)
				.mockResolvedValueOnce(next);
			let polling!: () => void;
			const pollStarted = new Promise<void>((resolve) => {
				polling = resolve;
			});
			let failPoll!: (error: Error) => void;
			const poll = spyOn(daemon, "job").mockImplementationOnce(() => {
				polling();
				return new Promise<JobRecord>((_resolve, reject) => {
					failPoll = reject;
				});
			});
			let confirmStop!: () => void;
			const stop = spyOn(daemon, "cancelJob").mockImplementationOnce(
				() =>
					new Promise<JobRecord>((resolve) => {
						confirmStop = () => resolve({ ...active, status: "canceled" });
					}),
			);
			try {
				const exporter = new ExportVideo("p");
				const run = exporter.start();
				await pollStarted;
				const stopped = exporter.cancel();
				const cancelReply = async () => {
					confirmStop();
					await stopped;
				};
				const pollFailure = async () => {
					failPoll(Error("status request disconnected"));
					await run;
				};
				if (first === "cancel reply") {
					await cancelReply();
					expect(exporter.store.get().status).toBe("canceled");
				} else {
					await pollFailure();
					expect(exporter.store.get().status).toBe("failed");
				}
				if (restart) await exporter.start();
				if (first === "cancel reply") await pollFailure();
				else await cancelReply();
				expect(exporter.store.get()).toMatchObject(
					restart
						? {
								status: "done",
								jobId: "second",
								file: "/second.mp4",
								error: null,
							}
						: { status: "canceled", jobId: "first", file: null, error: null },
				);
				expect(stop).toHaveBeenCalledTimes(1);
			} finally {
				start.mockRestore();
				poll.mockRestore();
				stop.mockRestore();
			}
		},
	);

	test("Stop during submission cancels that export once, and a subsequent export proceeds", async () => {
		let accept!: () => void;
		const pending = new Promise<void>((resolve) => {
			accept = resolve;
		});
		let finishCancel!: () => void;
		const delayedCancelReply = new Promise<void>((resolve) => {
			finishCancel = resolve;
		});
		const cancels: string[] = [];
		let submissions = 0;
		const fetch = spyOn(globalThis, "fetch").mockImplementation((async (
			input: RequestInfo | URL,
		) => {
			const path = String(input);
			let status = "done";
			if (path.endsWith("/projects/p/jobs")) {
				submissions++;
				if (submissions === 1) {
					await pending;
					status = "running";
				}
			} else if (path.endsWith("/jobs/job-1/cancel")) {
				cancels.push(path);
				await delayedCancelReply;
				status = "canceled";
			} else if (path.endsWith("/jobs/job-1?wait=1")) {
				status = cancels.length ? "canceled" : "done";
			} else {
				throw Error(`unexpected test request ${path}`);
			}
			return Response.json({
				job: {
					id: `job-${submissions}`,
					status,
					progress: 0,
					error: null,
					message: null,
				},
			});
		}) as typeof globalThis.fetch);
		try {
			const exporter = new ExportVideo("p");
			const run = exporter.start();
			expect(exporter.store.get()).toMatchObject({
				status: "running",
				jobId: null,
			});
			await exporter.cancel();
			await exporter.cancel();
			accept();
			await run;
			expect(exporter.store.get()).toMatchObject({
				status: "canceled",
				jobId: "job-1",
			});
			await exporter.start();
			expect(exporter.store.get()).toMatchObject({
				status: "done",
				jobId: "job-2",
			});
			expect(cancels).toEqual(["/api/jobs/job-1/cancel"]);
		} finally {
			accept();
			finishCancel();
			fetch.mockRestore();
		}
	});
});
