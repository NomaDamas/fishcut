// The approval cards of the chat (#2791) from the agent's tool to the record, with the real CLI on a synthetic project
// folder. No daemon and no model: the person is this test.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { PiStageApproval } from "@fishcut/core/agent";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { acquirePidLock, releasePidLock } from "@fishcut/core/pid-lock";
import {
	draftSha256,
	normalizeScriptText,
	scriptLinesSha256,
} from "@fishcut/core/project";
import { AgentPermissions } from "../src/agent-gate.ts";
import { StageApprovals, type StageAsks } from "../src/agent-stage-approval.ts";
import { runProductionCli, runWorkspaceCli } from "../src/pi-production-cli.ts";

const root = realpathSync(mkdtempSync("/tmp/fc-stage-card-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let made = 0;
/** A project whose earlier stages are done, and the tool of a turn whose person sits here. */
async function project({ ready = true } = {}) {
	const id = `p${++made}`;
	const dir = join(root, id);
	mkdirSync(dir);
	const doc = createDocument({ name: "하늘 브이로그" });
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	for (const note of ["facts", "plan", "hook-cta", "review_1", "visual_check"])
		writeFileSync(join(dir, `${note}.md`), `${note}\n`);
	writeFileSync(join(dir, "script.txt"), "첫 줄\n둘째 줄\n");
	const stages = new StageApprovals();
	let person: ReturnType<StageAsks["person"]> = "here";
	const asks: StageAsks = {
		person: () => person,
		save: () => {},
		ask: (...request) => stages.ask(id, ...request),
	};
	const tool = async (argv: string[], signal?: AbortSignal) =>
		(await runProductionCli(
			{ id, dir, doc },
			join(dir, "no-daemon"),
			argv,
			signal,
			undefined,
			undefined,
			true,
			undefined,
			undefined,
			asks,
		)) as Record<string, unknown>;
	if (ready)
		for (const [stage, note] of [
			["facts", "facts.md"],
			["plan_research", "plan.md"],
			["hook_cta_research", "hook-cta.md"],
			["script_listener_check", "review_1.md"],
			["visual_check", "visual_check.md"],
		] as const)
			expect(
				await tool(["stage", "done", stage, "--evidence", note]),
			).toMatchObject({ ok: true });
	const file = join(dir, "stages.json");
	return {
		id,
		dir,
		doc,
		stages,
		tool,
		script: (signal?: AbortSignal) =>
			tool(
				["stage", "approve", "script_approval", "--script", "script.txt"],
				signal,
			),
		draft: () => tool(["stage", "approve", "draft_approval"]),
		sits: (where: typeof person) => {
			person = where;
		},
		state: () => (existsSync(file) ? readFileSync(file, "utf8") : ""),
		record: (stage: string) =>
			JSON.parse(readFileSync(file, "utf8")).stages[stage],
		/** The card, once it is up. */
		card: async (): Promise<PiStageApproval> => {
			const end = Date.now() + 10_000;
			for (;;) {
				const card = stages.pending(id);
				if (card) return card;
				if (Date.now() > end) throw new Error("no card came up");
				await Bun.sleep(10);
			}
		},
	};
}

describe("what the person sees is what is recorded", () => {
	test("the script card has every line whole, and 「승인」 records exactly those lines as a card's approval", async () => {
		const p = await project();
		// longer than what the model is told of any text, with a word that a model's copy would lose, and one unseen character
		const text = [
			"첫 줄  ",
			"",
			`  ${"아주 긴 줄 ".repeat(200)}`,
			"token=abcdefgh1234 /Volumes/secret/file",
			"뒤집힌\u202e글자",
			...Array.from({ length: 200 }, (_, i) => `${i + 1}번째 문장입니다.`),
		].join("\r\n");
		writeFileSync(join(p.dir, "script.txt"), text);
		const lines = normalizeScriptText(text);
		const answer = p.script();
		const card = await p.card();
		if (card.kind !== "script") throw new Error("not the script card");
		expect(card.sha256).toBe(scriptLinesSha256(lines));
		expect(card.lines).toHaveLength(204);
		expect(card.lines.map((line) => line.text)).toEqual(
			lines.map((line) => line.replace("\u202e", "\\u{202e}")),
		);
		expect(card.lines.filter((line) => line.altered)).toHaveLength(1);
		expect(card.lines.some((line) => line.omitted)).toBe(false);
		expect(p.state()).not.toContain("script_approval");
		expect(await p.stages.answer(p.id, card.id, true)).toEqual({
			end: "approved",
		});
		expect(await answer).toEqual({
			ok: true,
			stage: "script_approval",
			approved: true,
		});
		expect(p.record("script_approval")).toMatchObject({
			status: "done",
			quote: "",
			via: "card",
			script_lines: lines,
			script_sha256: card.sha256,
		});
	});
	test("the draft card names the video, its length and its check, and records the hash of that document", async () => {
		const p = await project();
		const answer = p.draft();
		const card = await p.card();
		expect(card).toEqual({
			id: card.id,
			kind: "draft",
			sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
			name: { text: "하늘 브이로그" },
			duration_us: 0,
			checks: [{ text: "visual_check.md" }],
		});
		await p.stages.answer(p.id, card.id, true);
		expect(await answer).toMatchObject({ ok: true });
		expect(p.record("draft_approval")).toMatchObject({
			quote: "",
			via: "card",
			draft_sha256: draftSha256(JSON.parse(serializeDocument(p.doc))) ?? "",
		});
		expect(await p.tool(["stage", "check", "--for", "export"])).toMatchObject({
			ok: true,
			allowed: true,
		});
	});
	test.each([
		[
			"script",
			"script.txt",
			"첫 줄\n고친 줄\n",
			"대본이",
			(p: Awaited<ReturnType<typeof project>>) => p.script(),
		],
		[
			"draft",
			"document.json",
			serializeDocument(createDocument({ name: "다른 초안" })),
			"초안이나 확인 기록이",
			(p: Awaited<ReturnType<typeof project>>) => p.draft(),
		],
	])(
		"a %s that changed while its card waited is not recorded, and the agent is told to ask again",
		async (_kind, file, changed, what, ask) => {
			const p = await project();
			const answer = ask(p);
			const card = await p.card();
			const before = p.state();
			writeFileSync(join(p.dir, file), changed);
			expect(await p.stages.answer(p.id, card.id, true)).toMatchObject({
				end: "changed",
				what,
			});
			expect(await answer).toMatchObject({
				ok: false,
				code: "approval_changed",
				message: expect.stringContaining("call stage approve again"),
			});
			expect(p.state()).toBe(before);
			const again = ask(p);
			const next = await p.card();
			expect(next.sha256).not.toBe(card.sha256);
			await p.stages.answer(p.id, next.id, true);
			expect(await again).toMatchObject({ ok: true });
		},
	);
	test.each([
		[
			"the same file with other words",
			"visual_check.md",
			"초안이나 확인 기록이",
		],
		["another file", "review_9.md", "초안이나 확인 기록이"],
		// changed but not done again: the check itself does not hold any more
		["nothing", undefined, "승인에 필요한 앞 단계가"],
	])(
		"the check is on the draft's card too: done again with %s while it waits, it is not what the person saw",
		async (_with, note, what) => {
			const p = await project();
			const answer = p.draft();
			const card = await p.card();
			writeFileSync(join(p.dir, note ?? "visual_check.md"), "다시 본 기록\n");
			if (note)
				expect(
					await p.tool(["stage", "done", "visual_check", "--evidence", note]),
				).toMatchObject({ ok: true });
			const before = p.state();
			expect(await p.stages.answer(p.id, card.id, true)).toMatchObject({
				end: "changed",
				what,
			});
			expect(await answer).toMatchObject({ code: "approval_changed" });
			expect(p.state()).toBe(before);
		},
	);
	test.each([
		["facts.md", "승인에 필요한 앞 단계가", "evidence facts.md is missing"],
		["script.txt", "대본이", "script.txt is not a file"],
	])(
		"the person is told what is no longer there when %s goes while the card waits",
		async (note, what, reason) => {
			const p = await project();
			const answer = p.script();
			const card = await p.card();
			const before = p.state();
			rmSync(join(p.dir, note));
			expect(await p.stages.answer(p.id, card.id, true)).toMatchObject({
				end: "changed",
				what,
			});
			expect(await answer).toMatchObject({
				code: "approval_changed",
				reason: expect.stringContaining(reason),
			});
			expect(p.state()).toBe(before);
		},
	);
	test("the comparison is made inside the lock that every write of stages.json takes", async () => {
		const p = await project();
		const answer = p.script();
		const card = await p.card();
		const before = p.state();
		const lock = join(p.dir, ".fishcut", "stages.lock");
		expect(acquirePidLock(lock, false)).toBeUndefined();
		let outcome: unknown;
		const pressed = p.stages.answer(p.id, card.id, true).then((end) => {
			outcome = end;
		});
		try {
			// the CLI is up and waits for the lock: whatever it read before that, it must not go by
			await Bun.sleep(2_000);
			expect(outcome).toBeUndefined();
			writeFileSync(join(p.dir, "script.txt"), "첫 줄\n몰래 바꾼 줄\n");
		} finally {
			releasePidLock(lock);
		}
		await pressed;
		expect(outcome).toMatchObject({ end: "changed" });
		expect(await answer).toMatchObject({ code: "approval_changed" });
		expect(p.state()).toBe(before);
	}, 20_000);
});

describe("no card for what could not be recorded", () => {
	test("an earlier stage that is not done is what the agent is told to do", async () => {
		const p = await project({ ready: false });
		expect(await p.script()).toMatchObject({
			ok: false,
			code: "stage_requires",
			message: expect.stringContaining("Do what the reason says first"),
			reason: expect.stringContaining("needs script_listener_check done first"),
		});
		expect(await p.draft()).toMatchObject({
			ok: false,
			code: "stage_requires",
			reason: expect.stringContaining("needs visual_check done first"),
		});
	});
	test("an empty script, no script, a file outside the project or a link to one, and a document that cannot be read", async () => {
		const p = await project();
		const code = async (argv: string[]) =>
			(await p.tool(["stage", "approve", ...argv])).code;
		const script = (name: string) => ["script_approval", "--script", name];
		writeFileSync(join(p.dir, "script.txt"), " \n\n");
		expect(await code(script("script.txt"))).toBe("script_file_empty");
		expect(await code(["script_approval"])).toBe("script_missing");
		expect(await code(script("script_draft.txt"))).toBe("script_not_found");
		writeFileSync(join(root, "outside.txt"), "밖의 줄\n");
		symlinkSync(join(root, "outside.txt"), join(p.dir, "script_draft.md"));
		expect(await code(script("script_draft.md"))).toBe("script_not_found");
		for (const name of ["../outside.txt", join(root, "outside.txt")])
			expect(await p.tool(["stage", "approve", ...script(name)])).toMatchObject(
				{
					ok: false,
					message: expect.stringContaining("in the project folder"),
				},
			);
		writeFileSync(join(p.dir, "document.json"), "{");
		expect(await code(["draft_approval"])).toBe("document_unreadable");
		expect(p.stages.pending(p.id)).toBeUndefined();
	});
	test("a document the disk does not have is not asked about", async () => {
		const asked: string[] = [];
		const result = await runProductionCli(
			{ id: "x", dir: root, doc: createDocument({ name: "x" }) },
			"no-daemon",
			["stage", "approve", "draft_approval"],
			undefined,
			undefined,
			undefined,
			true,
			undefined,
			undefined,
			{
				person: () => "here",
				save: () => {
					throw new Error("disk full");
				},
				ask: async () => {
					asked.push("asked");
					return { end: "approved" };
				},
			},
		);
		expect(result).toMatchObject({ ok: false, code: "document_unsaved" });
		expect(asked).toEqual([]);
	});
});

test("words, a video file and a hash the agent passes on are not taken", async () => {
	const p = await project();
	for (const [argv, code] of [
		[["--quote", "좋아요"], "approval_option"],
		[["--quote=좋아요"], "approval_option"],
		[["--file", "video.mp4"], "approval_option"],
		[["--card", "a".repeat(64)], "production_cli_error"],
	] as const)
		expect([
			argv,
			(await p.tool(["stage", "approve", "draft_approval", ...argv])).code,
		]).toEqual([argv, code]);
	expect(await p.tool(["stage", "card", "draft_approval"])).toMatchObject({
		ok: false,
	});
	// the start window's conversation has no project, so no stage of one either
	for (const command of ["card", "approve", "status"])
		expect(
			await runWorkspaceCli("no-daemon", ["stage", command, "draft_approval"]),
		).toMatchObject({ ok: false, code: "project_required" });
	expect(p.stages.pending(p.id)).toBeUndefined();
	expect(p.state()).not.toContain("draft_approval");
});

describe("when nobody answers", () => {
	test.each([
		["nobody", "approval_unattended"],
		["elsewhere", "approval_not_here"],
	] as const)(
		"a turn whose person is %s is answered at once",
		async (where, code) => {
			const p = await project();
			p.sits(where);
			expect(await p.draft()).toMatchObject({
				ok: false,
				code,
				message: expect.stringContaining("othing was recorded"),
			});
			expect(p.stages.pending(p.id)).toBeUndefined();
		},
	);
	test("a turn that stops takes its request away, and a late 「승인」 records nothing", async () => {
		const p = await project();
		const stop = new AbortController();
		const answer = p.script(stop.signal);
		const card = await p.card();
		const before = p.state();
		stop.abort();
		expect(await answer).toMatchObject({ ok: false });
		expect(p.stages.pending(p.id)).toBeUndefined();
		expect(await p.stages.answer(p.id, card.id, true)).toBeUndefined();
		expect(p.state()).toBe(before);
	});
	test("「거절」 records nothing and the agent is told not to ask for the same thing again", async () => {
		const p = await project();
		const answer = p.script();
		const card = await p.card();
		const before = p.state();
		expect(await p.stages.answer(p.id, "another", true)).toBeUndefined();
		await p.stages.answer(p.id, card.id, false);
		expect(await answer).toMatchObject({
			ok: false,
			code: "approval_declined",
		});
		expect(p.state()).toBe(before);
	});
});

test("an approval the disk did not take is not called a change: its card stays, and 「승인」 works once it can be written", async () => {
	const p = await project();
	const answer = p.script();
	const card = await p.card();
	const before = p.state();
	chmodSync(p.dir, 0o555);
	try {
		await expect(p.stages.answer(p.id, card.id, true)).rejects.toThrow();
	} finally {
		chmodSync(p.dir, 0o755);
	}
	expect(p.state()).toBe(before);
	expect(p.stages.pending(p.id)).toEqual(card);
	expect(await p.stages.answer(p.id, card.id, true)).toEqual({
		end: "approved",
	});
	expect(await answer).toMatchObject({ ok: true, approved: true });
});

test("an approval that could not be written waits on, and is written once however often it is pressed", async () => {
	const stages = new StageApprovals();
	const card = { kind: "script", sha256: "a", lines: [{ text: "x" }] } as const;
	let tries = 0;
	const outcome = stages.ask(
		"p",
		card,
		async () => {
			await Bun.sleep(5);
			if (++tries === 1) throw new Error("busy");
			return { end: "approved" };
		},
		undefined,
	);
	const id = stages.pending("p")?.id ?? "";
	await expect(stages.answer("p", id, true)).rejects.toThrow("busy");
	expect(stages.pending("p")?.id).toBe(id);
	const [first, second, no] = await Promise.all([
		stages.answer("p", id, true),
		stages.answer("p", id, true),
		stages.answer("p", id, false),
	]);
	expect([first, second, no]).toEqual([
		{ end: "approved" },
		undefined,
		undefined,
	]);
	expect(tries).toBe(2);
	expect(await outcome).toEqual({ end: "approved" });
	expect(stages.pending("p")).toBeUndefined();
});

test("only a turn that may ask its person for a permission may show a card, and its end takes the card away", async () => {
	const permissions = new AgentPermissions(root);
	const turn = (unattended: boolean) =>
		permissions.turn({
			id: "video",
			conversation: "default",
			cwd: root,
			project: root,
			skillDirs: [],
			unattended,
			response: true,
		});
	expect(permissions.person("video")).toBe("elsewhere");
	turn(true).end(false);
	const unattended = turn(true);
	expect(permissions.person("video")).toBe("nobody");
	unattended.end(false);
	expect(permissions.person("video")).toBe("elsewhere");
	const attended = turn(false);
	expect(permissions.person("video")).toBe("here");
	expect(permissions.person("another")).toBe("elsewhere");
	const waits = permissions.stages.ask(
		"video",
		{ kind: "script", sha256: "a", lines: [] },
		async () => ({ end: "approved" }),
		undefined,
	);
	attended.end(false);
	expect(await waits).toEqual({ end: "declined" });
	expect(permissions.person("video")).toBe("elsewhere");
});

test("a gate that is no response, as a worker subagent's own (#2599), has no person and leaves the card of the response alone", async () => {
	const permissions = new AgentPermissions(root);
	const gate = (response?: true) =>
		permissions.turn({
			id: "video",
			conversation: "default",
			cwd: root,
			project: root,
			skillDirs: [],
			response,
		});
	const worker = gate();
	expect(permissions.person("video")).toBe("elsewhere");
	const response = gate(true);
	const another = gate();
	expect(permissions.person("video")).toBe("here");
	const waits = permissions.stages.ask(
		"video",
		{ kind: "script", sha256: "a", lines: [] },
		async () => ({ end: "approved" }),
		undefined,
	);
	const card = permissions.stages.pending("video");
	// one began before the response and one while it runs; a person or the clock may stop either
	worker.end(true);
	another.end(false);
	expect(permissions.stages.pending("video")).toBe(card);
	expect(permissions.person("video")).toBe("here");
	response.end(false);
	expect(await waits).toEqual({ end: "declined" });
	expect(permissions.person("video")).toBe("elsewhere");
	// a response that ended long ago ends nothing of the next one either
	gate(true);
	response.end(true);
	expect(permissions.person("video")).toBe("here");
});
