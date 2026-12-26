// `stage` (#1609) on synthetic project folders, and the fishcut-stage-gates hook scripts on synthetic hook inputs.
// No daemon: stage never starts one.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_SHELL_ENV } from "@fishcut/core/agent";
import { createDocument } from "@fishcut/core/document";
import { projectOutputFolder } from "@fishcut/core/protocol/output-folder";
import { run } from "../src/cli.ts";
import { moovPlace, resolvePublishFile } from "../src/import-export.ts";
import { gatedCalls, shellCommands } from "../src/stage.ts";

const ROOT = resolve(import.meta.dir, "../../..");
const FISHCUT = join(ROOT, "fishcut");
const HOOKS = join(ROOT, "plugins/fishcut-stage-gates/hooks");
const temp = mkdtempSync(join(tmpdir(), "stage-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

let n = 0;
function project(lines = [{ id: "l1", text: "첫 줄", words: [] }]): string {
	const dir = join(temp, `p${++n}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "document.json"),
		JSON.stringify({ script: { lines }, tracks: [], assets: [] }),
	);
	writeFileSync(join(dir, "review_1.md"), "첫 청취자 확인\n");
	writeFileSync(join(dir, "facts.md"), "확인한 사실\n");
	writeFileSync(join(dir, "plan.md"), "기획 조사\n");
	writeFileSync(join(dir, "hook-cta.md"), "도입부와 CTA 조사\n");
	writeFileSync(join(dir, "approved.txt"), "첫 줄\n");
	writeFileSync(join(dir, "visual.md"), "시각 검증\n");
	return dir;
}

async function cli(args: string[], cwd = temp, stdin = "") {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(args, {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => stdin,
		cwd,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

async function researchDone(dir: string) {
	for (const [id, file] of [
		["facts", "facts.md"],
		["plan_research", "plan.md"],
		["hook_cta_research", "hook-cta.md"],
	] as const)
		expect(
			(await cli(["stage", "done", id, "--evidence", file, "--project", dir]))
				.code,
		).toBe(0);
}

async function approveAll(dir: string) {
	await researchDone(dir);
	for (const args of [
		["stage", "done", "script_listener_check", "--evidence", "review_1.md"],
		[
			"stage",
			"approve",
			"script_approval",
			"--script",
			"approved.txt",
			"--quote",
			"좋아요 진행해요",
		],
		["stage", "done", "visual_check", "--evidence", "visual.md"],
		["stage", "approve", "draft_approval", "--quote", "내보내세요"],
	])
		expect((await cli([...args, "--project", dir])).code).toBe(0);
}

describe("stage commands", () => {
	test("outside a project it is an error (1), not a block", async () => {
		const r = await cli(["stage", "check", "--for", "export"], temp);
		expect(r.code).toBe(1);
		expect(r.err).toContain("not_a_project");
	});
	test("status lists every stage and the next step, from the project folder", async () => {
		const dir = project();
		const r = await cli(["stage", "status"], dir);
		expect(r.code).toBe(0);
		expect(r.out).toContain("facts                  pending");
		expect(r.out).toContain("next: start facts");
	});
	test("check blocks with exit 2 and says why, then allows after the stages", async () => {
		const dir = project();
		const blocked = await cli([
			"stage",
			"check",
			"--for",
			"speech.synthesize",
			"--project",
			dir,
			"--json",
		]);
		expect(blocked.code).toBe(2);
		expect(JSON.parse(blocked.out)).toMatchObject({
			ok: true,
			allowed: false,
			blocked: [{ stage: "script_approval", reason: "not started" }],
		});
		await approveAll(dir);
		for (const gate of ["speech.synthesize", "export"])
			expect(
				(await cli(["stage", "check", "--for", gate, "--project", dir])).code,
			).toBe(0);
		const state = JSON.parse(readFileSync(join(dir, "stages.json"), "utf8"));
		expect(state.stages.script_approval.quote).toBe("좋아요 진행해요");
	});
	// d6cad9dbb: vary the number and arrival order of concurrent writers to the same stage file.
	for (const count of [2, 3, 5]) {
		test(`parallel CLI writers preserve ${count} distinct approvals and unrelated stages`, async () => {
			const dir = project();
			const video = join(dir, "review.mp4");
			writeFileSync(video, "");
			truncateSync(video, 32 * 1024 * 1024);
			const quotes = Array.from(
				{ length: count },
				(_, i) => `approved version ${i}`,
			);
			const commands = [
				["start", "scene_plan"],
				["done", "visual_check", "--evidence", "visual.md"],
				...quotes.map((quote) => [
					"approve",
					"draft_approval",
					"--file",
					video,
					"--quote",
					quote,
				]),
			];
			if (count % 2 === 0) commands.reverse();
			const exits = await Promise.all(
				commands.map(
					(args) =>
						Bun.spawn([FISHCUT, "stage", ...args, "--project", dir], {
							stdout: "ignore",
							stderr: "inherit",
						}).exited,
				),
			);
			expect(exits).toEqual(commands.map(() => 0));
			const state = JSON.parse(
				readFileSync(join(dir, "stages.json"), "utf8"),
			).stages;
			expect(state.scene_plan.status).toBe("in_progress");
			expect(state.visual_check.status).toBe("done");
			const approvals = [...state.draft_approval.history, state.draft_approval];
			expect(approvals.map((a) => a.quote).sort()).toEqual([...quotes].sort());
			expect(approvals.map((a) => a.approved_at)).toEqual(
				approvals.map((a) => a.approved_at).sort(),
			);
		});
	}
	test("a changed script ends the approval (check says so)", async () => {
		const dir = project();
		await approveAll(dir);
		writeFileSync(
			join(dir, "document.json"),
			JSON.stringify({
				script: { lines: [{ id: "l1", text: "고친 줄", words: [] }] },
				tracks: [],
				assets: [],
			}),
		);
		const r = await cli([
			"stage",
			"check",
			"--for",
			"speech.synthesize",
			"--project",
			dir,
		]);
		expect(r.code).toBe(2);
		expect(r.out).toContain(
			'differ at line 1: approved "첫 줄", document "고친 줄"',
		);
	});
	test("the script is approved from its file before the document has one", async () => {
		const dir = project([]);
		await researchDone(dir);
		expect(
			(
				await cli([
					"stage",
					"done",
					"script_listener_check",
					"--evidence",
					"review_1.md",
					"--project",
					dir,
				])
			).code,
		).toBe(0);
		const noFile = await cli([
			"stage",
			"approve",
			"script_approval",
			"--quote",
			"네",
			"--project",
			dir,
		]);
		expect(noFile.code).toBe(1);
		expect(noFile.err).toContain("script_missing");
		writeFileSync(join(dir, "empty.txt"), "\n  \n");
		const empty = await cli([
			"stage",
			"approve",
			"script_approval",
			"--script",
			"empty.txt",
			"--quote",
			"네",
			"--project",
			dir,
		]);
		expect(empty.code).toBe(1);
		expect(empty.err).toContain("script_file_empty");
		const ok = await cli([
			"stage",
			"approve",
			"script_approval",
			"--script",
			"approved.txt",
			"--quote",
			"네",
			"--project",
			dir,
		]);
		expect(ok.code).toBe(0);
		const check = await cli([
			"stage",
			"check",
			"--for",
			"speech.synthesize",
			"--project",
			dir,
		]);
		expect(check.code).toBe(2);
		expect(check.out).toContain("script.set");
	});
	test("done refuses an approval stage, approve refuses an empty quote", async () => {
		const dir = project();
		const done = await cli([
			"stage",
			"done",
			"draft_approval",
			"--evidence",
			"visual.md",
			"--project",
			dir,
		]);
		expect(done.code).toBe(1);
		expect(done.err).toContain("needs_approval");
		const quote = await cli([
			"stage",
			"approve",
			"draft_approval",
			"--quote",
			" ",
			"--project",
			dir,
		]);
		expect(quote.code).toBe(1);
		expect(quote.err).toContain("quote_missing");
	});
	test("the agent's shell cannot record a person's approval, the other stage commands run there (#2572)", async () => {
		const dir = project();
		await researchDone(dir);
		const file = join(dir, "stages.json");
		const before = readFileSync(file, "utf8");
		const approvals = [
			["script_approval", "--script", "approved.txt"],
			["draft_approval"],
			["draft_approval", "--file", "visual.md"],
		];
		process.env[AGENT_SHELL_ENV] = "1";
		try {
			for (const args of approvals) {
				const r = await cli([
					"stage",
					"approve",
					...args,
					"--quote",
					"좋아요 진행해요",
					"--project",
					dir,
					"--json",
				]);
				expect(r.code).toBe(1);
				const { error } = JSON.parse(r.out || r.err);
				expect(error.code).toBe("agent_shell_refused");
				if (args.includes("--file")) {
					// no card for a video file (#2094): the user records it, from any folder
					expect(error.next_argv).toContain(dir);
					expect(error.next_argv).toContain(
						realpathSync(join(dir, "visual.md")),
					);
					expect(error.next_argv.slice(-2)).toEqual([
						"--quote",
						"좋아요 진행해요",
					]);
				} else {
					// the card (#2791); never a command for the shell, which would be refused again
					expect(error.next_argv).toBeNull();
					expect(error.message).toContain("fishcut_cli");
					expect(error.message).toContain(`["stage","approve","${args[0]}"`);
				}
			}
			expect(readFileSync(file, "utf8")).toBe(before);
			for (const args of [
				["status"],
				["start", "script_listener_check"],
				["done", "script_listener_check", "--evidence", "review_1.md"],
			])
				expect((await cli(["stage", ...args, "--project", dir])).code).toBe(0);
		} finally {
			delete process.env[AGENT_SHELL_ENV];
		}
		const person = await cli([
			"stage",
			"approve",
			"script_approval",
			"--script",
			"approved.txt",
			"--quote",
			"좋아요 진행해요",
			"--project",
			dir,
		]);
		expect(person.code).toBe(0);
	});
	test("the daemon's card commands: what a card shows, then the approval only while it is still that (#2791)", async () => {
		const dir = project();
		await researchDone(dir);
		const stage = async (...args: string[]) => {
			const r = await cli(["stage", ...args, "--project", dir, "--json"]);
			return { code: r.code, body: JSON.parse(r.out || r.err) };
		};
		const script = ["script_approval", "--script", "approved.txt"];
		const file = join(dir, "stages.json");
		const before = readFileSync(file, "utf8");
		expect((await stage("card", ...script)).body.error.code).toBe(
			"stage_requires",
		);
		await stage("done", "script_listener_check", "--evidence", "review_1.md");
		writeFileSync(join(dir, "approved.txt"), " 첫 줄 \r\n\r\n둘째 줄\n");
		const shown = await stage("card", ...script);
		expect(shown.body).toMatchObject({
			ok: true,
			script_lines: ["첫 줄", "둘째 줄"],
		});
		writeFileSync(join(dir, "approved.txt"), "첫 줄\n고친 줄\n");
		const unchanged = readFileSync(file, "utf8");
		const press = () =>
			stage("approve", ...script, "--card", shown.body.sha256);
		expect((await press()).body.error.code).toBe("approval_changed");
		expect(readFileSync(file, "utf8")).toBe(unchanged);
		expect(unchanged).not.toBe(before);
		// the same lines again, written another way
		writeFileSync(join(dir, "approved.txt"), "첫 줄\n둘째 줄");
		expect((await press()).body.record).toMatchObject({
			quote: "",
			via: "card",
			script_lines: ["첫 줄", "둘째 줄"],
		});
		// no words are taken beside a card
		const both = await stage(
			"approve",
			...script,
			"--card",
			shown.body.sha256,
			"--quote",
			"좋아요",
		);
		expect(both.body.error.code).toBe("usage");
	});
	test("an approval without words needs the hash of a card, and never comes from the agent's shell (#2791)", async () => {
		const dir = project();
		const doc = { ...createDocument({ name: "하늘 브이로그" }), notes: [] };
		writeFileSync(join(dir, "document.json"), JSON.stringify(doc));
		const run = (...args: string[]) =>
			cli(["stage", ...args, "--project", dir]);
		await run("done", "visual_check", "--evidence", "visual.md");
		const file = join(dir, "stages.json");
		const before = readFileSync(file, "utf8");
		const shown = JSON.parse(
			(await run("card", "draft_approval", "--json")).out,
		);
		const approve = async (...args: string[]) => {
			const r = await run("approve", "draft_approval", ...args, "--json");
			return JSON.parse(r.out || r.err).error?.code;
		};
		expect(await approve()).toBe("quote_missing");
		expect(await approve("--quote", " ")).toBe("quote_missing");
		for (const card of ["", "yes", shown.sha256.slice(1)])
			expect(await approve(`--card=${card}`)).toBe("usage");
		expect(await approve(`--card=${"0".repeat(64)}`)).toBe("approval_changed");
		process.env[AGENT_SHELL_ENV] = "1";
		try {
			expect(await approve(`--card=${shown.sha256}`)).toBe(
				"agent_shell_refused",
			);
		} finally {
			delete process.env[AGENT_SHELL_ENV];
		}
		expect(readFileSync(file, "utf8")).toBe(before);
		// neither command is told of
		const help = await cli(["stage", "--help"]);
		expect(help.out).toContain("stage approve");
		expect(help.out).not.toMatch(/--card|stage card/);
		expect(await approve(`--card=${shown.sha256}`)).toBeUndefined();
	});
	test("the draft card names the video of the document whose hash it gives (#2791)", async () => {
		const dir = project();
		const card = async () =>
			JSON.parse(
				(
					await cli([
						"stage",
						"card",
						"draft_approval",
						"--project",
						dir,
						"--json",
					])
				).out,
			);
		await cli([
			"stage",
			"done",
			"visual_check",
			"--evidence",
			"visual.md",
			"--project",
			dir,
		]);
		// no name in this document: nothing to show, so no card
		expect((await card()).error.code).toBe("document_unreadable");
		const doc = { ...createDocument({ name: "하늘 브이로그" }), notes: [] };
		writeFileSync(join(dir, "document.json"), JSON.stringify(doc));
		expect(await card()).toMatchObject({
			ok: true,
			name: "하늘 브이로그",
			duration_us: 0,
			shows: ["visual.md"],
		});
	});
	test("evidence is relative to the project and must stay inside it", async () => {
		const dir = project();
		writeFileSync(join(temp, "outside.md"), "x");
		const outside = await cli([
			"stage",
			"done",
			"visual_check",
			"--evidence",
			"../outside.md",
			"--project",
			dir,
		]);
		expect(outside.code).toBe(1);
		expect(outside.err).toContain("evidence_outside_project");
	});
	test("the report, sheet and pictures of frames --guides are refused as evidence (#2595)", async () => {
		const dir = project();
		const folder = join(dir, "review");
		mkdirSync(folder);
		writeFileSync(
			join(folder, "frames.json"),
			JSON.stringify({
				guides_drawn: true,
				sheet: { file: "sheet.png" },
				frames: [{ file: "001-0.000s.png" }],
			}),
		);
		writeFileSync(join(folder, "sheet.png"), "sheet");
		writeFileSync(join(folder, "001-0.000s.png"), "picture");
		writeFileSync(join(folder, "notes.md"), "seen");
		const done = (file: string) =>
			cli([
				"stage",
				"done",
				"visual_check",
				"--evidence",
				file,
				"--project",
				dir,
			]);
		for (const file of ["frames.json", "sheet.png", "001-0.000s.png"]) {
			const no = await done(`review/${file}`);
			expect(no.code).toBe(1);
			expect(no.err).toContain("evidence_guides_drawn");
		}
		// a note beside them is not one of the drawn pictures
		expect((await done("review/notes.md")).code).toBe(0);
	});
	test("a broken stages.json blocks check (2) and is an error elsewhere (1)", async () => {
		const dir = project();
		writeFileSync(join(dir, "stages.json"), "{ broken");
		const check = await cli([
			"stage",
			"check",
			"--for",
			"export",
			"--project",
			dir,
		]);
		expect(check.code).toBe(2);
		expect(check.out).toContain("stages.json is not JSON");
		expect((await cli(["stage", "status", "--project", dir])).code).toBe(1);
	});
	test("publish upload waits for an export newer than the draft approval", async () => {
		const dir = project();
		await approveAll(dir);
		const args = [
			"stage",
			"check",
			"--for",
			"publish.upload",
			"--project",
			dir,
		];
		expect((await cli(args)).out).toContain("no export yet");
		mkdirSync(join(dir, "exports"));
		const file = join(dir, "exports/v-r1.mp4");
		writeFileSync(file, "mp4");
		utimesSync(file, new Date(0), new Date(0));
		expect((await cli(args)).out).toContain("older than the draft_approval");
		utimesSync(file, new Date(), new Date(Date.now() + 5000));
		expect((await cli(args)).code).toBe(0);
	});
	// 128dd97f0 / 0ef642d70: the current native handoff ties publishing to the approved render inputs and export time.
	test("publish preflight follows the approved document across newer exports, drawn edits and edit notes", async () => {
		const dir = project();
		const old = process.env.FISHCUT_OUTPUT_DIR;
		try {
			process.env.FISHCUT_OUTPUT_DIR = join(temp, "dated-approvals");
			const document = join(dir, "document.json");
			const original = {
				...createDocument({ name: "Synthetic short" }),
				script: { lines: [{ id: "l1", text: "첫 줄", words: [] }] },
			};
			writeFileSync(document, JSON.stringify(original));
			await approveAll(dir);
			const approvedAt = Date.parse(
				stateOf(dir).stages.draft_approval.approved_at,
			);
			const renders = projectOutputFolder(dir);
			mkdirSync(renders, { recursive: true });
			const file = join(renders, "approved-cut.mp4");
			writeFileSync(file, "synthetic export");
			for (const delta of [-2000, 2000]) {
				const time = new Date(approvedAt + delta);
				utimesSync(file, time, time);
				for (let mask = 0; mask < 4; mask++) {
					const changed = Boolean(mask & 1);
					writeFileSync(
						document,
						JSON.stringify({
							...original,
							...(changed
								? { canvas: { ...original.canvas, width: 1440 } }
								: {}),
							...(mask & 2
								? {
										notes: [
											{
												id: "note",
												text: "A private edit note",
												at_us: 0,
												author: "human",
												status: "open",
											},
										],
									}
								: {}),
						}),
					);
					const args = [
						"stage",
						"check",
						"--for",
						"publish.upload",
						"--project",
						dir,
						"--json",
					];
					const result = await cli(args);
					const expected = !changed && delta > 0;
					expect(result.code).toBe(expected ? 0 : 2);
					expect(JSON.parse(result.out).allowed).toBe(expected);
				}
			}
		} finally {
			if (old === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
			else process.env.FISHCUT_OUTPUT_DIR = old;
		}
	});
	test("publishing checks the completed MP4 in the configured renders folder", async () => {
		const dir = project();
		const old = process.env.FISHCUT_OUTPUT_DIR;
		try {
			process.env.FISHCUT_OUTPUT_DIR = join(temp, "results");
			await approveAll(dir);
			const args = [
				"stage",
				"check",
				"--for",
				"publish.upload",
				"--project",
				dir,
			];
			const renders = projectOutputFolder(dir);
			mkdirSync(renders, { recursive: true });
			mkdirSync(join(dir, "exports"));
			writeFileSync(join(dir, "exports", "old.mp4"), "mp4");
			writeFileSync(join(renders, "short.partial-123.mp4"), "partial");
			expect((await cli(args)).code).toBe(2);
			const file = join(renders, "short.mp4");
			writeFileSync(file, "mp4");
			utimesSync(file, new Date(), new Date(Date.now() + 5000));
			expect((await cli(args)).code).toBe(0);
		} finally {
			if (old === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
			else process.env.FISHCUT_OUTPUT_DIR = old;
		}
	});
});

/** A synthetic MP4 of top-level boxes only. */
const boxes = (...parts: [type: string, payload: string][]): Buffer =>
	Buffer.concat(
		parts.map(([type, payload]) => {
			const head = Buffer.alloc(8);
			head.writeUInt32BE(8 + Buffer.byteLength(payload), 0);
			head.write(type, 4, "latin1");
			return Buffer.concat([head, Buffer.from(payload)]);
		}),
	);
const FTYP: [string, string] = ["ftyp", "isom"];
const MOOV: [string, string] = ["moov", "index"];

/** A video another editor exported (`moov` last) outside every project, written a minute ago. */
function externalVideo(name = "capcut.mp4", media = "frames"): string {
	const dir = join(temp, `external${++n}`);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, name);
	writeFileSync(path, boxes(FTYP, ["mdat", media], MOOV));
	const earlier = new Date(Date.now() - 60_000);
	utimesSync(path, earlier, earlier);
	return path;
}

/** Runs `fn` with a results root of its own, so `renders/` and `publish/` are two folders as in real use. */
async function withResultsRoot<T>(fn: () => Promise<T>): Promise<T> {
	const old = process.env.FISHCUT_OUTPUT_DIR;
	try {
		process.env.FISHCUT_OUTPUT_DIR = join(temp, `results${++n}`);
		return await fn();
	} finally {
		if (old === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
		else process.env.FISHCUT_OUTPUT_DIR = old;
	}
}

const check = (
	dir: string,
	file?: string,
	cwd = temp,
	gate = "publish.upload",
) =>
	cli(
		[
			"stage",
			"check",
			"--for",
			gate,
			"--project",
			dir,
			...(file === undefined ? [] : ["--file", file]),
		],
		cwd,
	);

const visualDone = async (dir: string) =>
	expect(
		(
			await cli([
				"stage",
				"done",
				"visual_check",
				"--evidence",
				"visual.md",
				"--project",
				dir,
			])
		).code,
	).toBe(0);

const approveVideo = (dir: string, file: string, cwd = temp) =>
	cli(
		[
			"stage",
			"approve",
			"draft_approval",
			"--file",
			file,
			"--quote",
			"이 영상 올려요",
			"--project",
			dir,
		],
		cwd,
	);

const stateOf = (dir: string) =>
	JSON.parse(readFileSync(join(dir, "stages.json"), "utf8"));

describe("publishing a video exported by another editor (#1903)", () => {
	test("export elsewhere, review copy, visual check, approval of the video, check of the named path", () =>
		withResultsRoot(async () => {
			const dir = project([]);
			const source = externalVideo();
			// what `publish review --file` does with it: a moov-last outside file is rewritten into publish/
			const review = await resolvePublishFile(
				source,
				source,
				{
					path: dir,
					output_path: projectOutputFolder(dir, "renders"),
					publish_dir: projectOutputFolder(dir, "publish"),
				},
				async (args) => {
					writeFileSync(
						args.at(-1) as string,
						boxes(FTYP, MOOV, ["mdat", "frames"]),
					);
				},
			);
			const copy = review.imported?.to as string;
			expect(moovPlace(copy)).toBe("first");
			expect(readFileSync(copy).equals(readFileSync(source))).toBe(false);

			await visualDone(dir);
			const early = await check(dir, source);
			expect(early.code).toBe(2);
			expect(early.out).toContain("draft_approval         not started");

			const approved = await approveVideo(dir, source);
			expect(approved.err).toBe("");
			expect(approved.code).toBe(0);
			const record = stateOf(dir).stages.draft_approval;
			expect(record.file).toEqual({
				path: "capcut.mp4",
				sha256: new Bun.CryptoHasher("sha256")
					.update(readFileSync(source))
					.digest("hex"),
			});
			expect(record.draft_sha256).toBeUndefined();
			expect(readFileSync(join(dir, "stages.json"), "utf8")).not.toContain(
				temp,
			);

			const ok = await check(dir, source);
			expect(ok.out).toContain("allowed publish.upload");
			expect(ok.out).toContain("only for publishing that file");
			expect(ok.code).toBe(0);

			const staged = await check(dir, copy);
			expect(staged.code).toBe(2);
			expect(staged.out).toContain("the approval is for another file");

			const without = await check(dir);
			expect(without.code).toBe(2);
			expect(without.out).toContain("pass --file");

			const exp = await check(dir, undefined, temp, "export");
			expect(exp.code).toBe(2);
			expect(exp.out).toContain("approves no export");

			const status = await cli(["stage", "status", "--project", dir]);
			expect(status.out).toContain("draft_approval         done");
			expect(status.out).not.toContain("stage approve draft_approval");
		}));

	test("a file approval needs no readable document, and publishing still needs the visual check", async () => {
		const dir = project([]);
		const source = externalVideo();
		writeFileSync(join(dir, "document.json"), "{ broken");
		expect((await approveVideo(dir, source)).code).toBe(0);
		const blocked = await check(dir, source);
		expect(blocked.code).toBe(2);
		expect(blocked.out).toContain("visual_check           not started");
		expect(blocked.out).not.toContain("document.json cannot be read");
		await visualDone(dir);
		expect((await check(dir, source)).code).toBe(0);
		// the bytes at the approved path changed: another file
		writeFileSync(source, boxes(FTYP, ["mdat", "edited again"], MOOV));
		expect((await check(dir, source)).out).toContain(
			"the approval is for another file",
		);
	});

	test("--file is read as publish --file reads it: the project's file first, else the caller's folder", async () => {
		const dir = project();
		const source = externalVideo("v.mp4", "outside");
		const elsewhere = resolve(source, "..");
		writeFileSync(join(dir, "v.mp4"), boxes(FTYP, ["mdat", "inside"], MOOV));
		await visualDone(dir);
		expect((await approveVideo(dir, "v.mp4", elsewhere)).code).toBe(0);
		expect(stateOf(dir).stages.draft_approval.file.path).toBe("v.mp4");
		expect((await check(dir, "v.mp4", elsewhere)).code).toBe(0);
		expect((await check(dir, join(dir, "v.mp4"))).code).toBe(0);
		expect((await check(dir, source)).code).toBe(2);
		// not in the project: the caller's folder
		writeFileSync(join(elsewhere, "only.mp4"), "only");
		expect((await approveVideo(dir, "only.mp4", elsewhere)).code).toBe(0);
		expect(stateOf(dir).stages.draft_approval.file.path).toBe("only.mp4");
		expect((await check(dir, "only.mp4", elsewhere)).code).toBe(0);
		expect(stateOf(dir).stages.draft_approval.history[0].file.path).toBe(
			"v.mp4",
		);
		// an absolute path into the project is stored project-relative, also through a link to the folder
		const link = join(temp, `link${++n}`);
		symlinkSync(dir, link);
		expect((await approveVideo(dir, join(link, "v.mp4"))).code).toBe(0);
		expect(stateOf(dir).stages.draft_approval.file.path).toBe("v.mp4");
	});

	test("--file that is not a file is refused by approve and blocks check", async () => {
		const dir = project();
		await visualDone(dir);
		for (const given of ["missing.mp4", temp, "", "~someone/v.mp4"]) {
			const approve = await approveVideo(dir, given);
			expect(approve.code).toBe(1);
			expect(approve.err).toContain("file_not_found");
			const r = await check(dir, given);
			expect(r.code).toBe(2);
			expect(r.out).toContain("is not a file");
		}
	});

	test("--file belongs to the draft approval and the publish.upload check only", async () => {
		const dir = project();
		const source = externalVideo();
		for (const gate of ["export", "speech.synthesize"]) {
			const r = await check(dir, source, temp, gate);
			expect(r.code).toBe(1);
			expect(r.err).toContain("error usage: --file");
		}
		const script = await cli([
			"stage",
			"approve",
			"script_approval",
			"--file",
			source,
			"--quote",
			"네",
			"--project",
			dir,
		]);
		expect(script.code).toBe(1);
		expect(script.err).toContain("file_not_used");
		for (const args of [
			["status"],
			["start", "draft_approval"],
			["done", "visual_check", "--evidence", "visual.md"],
		]) {
			const r = await cli([
				"stage",
				...args,
				"--file",
				source,
				"--project",
				dir,
			]);
			expect(r.code).toBe(1);
			expect(r.err).toContain("error usage: --file");
		}
	});

	test("a document approval covers --file only when it is a completed export written after it", () =>
		withResultsRoot(async () => {
			const dir = project();
			await approveAll(dir);
			const renders = projectOutputFolder(dir, "renders");
			const publish = projectOutputFolder(dir, "publish");
			mkdirSync(renders, { recursive: true });
			mkdirSync(publish, { recursive: true });
			const later = new Date(Date.now() + 5000);
			const write = (path: string, at: Date) => {
				writeFileSync(path, "mp4");
				utimesSync(path, at, at);
				return path;
			};
			const fresh = write(join(renders, "fresh.mp4"), later);
			const old = write(join(renders, "old.mp4"), new Date(0));
			const copy = write(join(publish, "fresh.mp4"), later);
			const other = externalVideo();

			expect((await check(dir)).code).toBe(0);
			expect((await check(dir, fresh)).code).toBe(0);
			const stale = await check(dir, old);
			expect(stale.code).toBe(2);
			expect(stale.out).toContain("older than the draft_approval");
			// the newest export is fine, and that no longer lets another video through
			for (const file of [other, copy]) {
				const r = await check(dir, file);
				expect(r.code).toBe(2);
				expect(r.out).toContain("not one of the project's completed exports");
				expect(r.out).toContain("stage approve draft_approval --file");
			}
			const missing = await check(dir, join(renders, "nope.mp4"));
			expect(missing.code).toBe(2);
			expect(missing.out).toContain("is not a file");
		}));
});

describe("reading a gated command line", () => {
	const flags = new Set(["json", "wait", "no-start", "dry-run", "help"]);
	test("shell words", () => {
		expect(
			shellCommands(`cd "/a b" && ./fishcut export --name 'x y'; echo \\;ok`),
		).toEqual([
			["cd", "/a b"],
			["./fishcut", "export", "--name", "x y"],
			["echo", ";ok"],
		]);
	});
	test("words the shell may make another text of are marked, the others are not", () => {
		const unsure = new Set<string>();
		const command = [
			"a",
			"'$1'",
			'"$2"',
			'"\\$3"',
			'"\\"4\\""',
			'"\\u5"',
			"$6",
			"`7`",
			"8",
			// outside quotes the shell expands globs, braces and a leading tilde: the word read here is not the one it passes
			"a*",
			"{a,b}",
			"~/x",
			"f?",
			"g[1]",
			"x=~/p",
			"m~n",
			// in quotes, escaped, or a tilde inside a word: the text is the one it passes
			"'b*'",
			"'{c,d}'",
			"'~/y'",
			'"e[1]"',
			'"{f,g}"',
			'"~/z"',
			"h\\*",
		].join(" ");
		expect(shellCommands(command, unsure)).toEqual([
			[
				...["a", "$1", "$2", "$3", '"4"', "u5", "$6", "`7`", "8"],
				...["a*", "{a,b}", "~/x", "f?", "g[1]", "x=~/p", "m~n"],
				...["b*", "{c,d}", "~/y", "e[1]", "{f,g}", "~/z", "h*"],
			],
		]);
		expect([...unsure].sort()).toEqual(
			[
				"$2",
				"$6",
				"`7`",
				"u5",
				"a*",
				"{a,b}",
				"~/x",
				"f?",
				"g[1]",
				"x=~/p",
			].sort(),
		);
	});
	// b1ba89296: the normal CLI and job forms identify the same explicitly named input in literal JSON.
	test("the stage hook identifies the reviewed file field across publish command forms and option spellings", () => {
		for (const command of ["publish upload demo", "job publish.upload"]) {
			for (const separator of [" ", "="]) {
				for (const title of ["Draft review", "여름 장면", "Scene 3"]) {
					for (const field of ["file", "result_file"] as const) {
						const selection =
							field === "file"
								? { file: "renders/sample.mp4" }
								: { result_file: { folder: "renders", name: "sample.mp4" } };
						const params = JSON.stringify({ title, ...selection });
						const calls = gatedCalls(
							`./fishcut ${command} --params${separator}'${params}'`,
							"/w",
							flags,
						);
						expect(calls).toEqual([
							{ gate: "publish.upload", project: "/w", paramsFile: field },
						]);
					}
				}
			}
		}
	});

	test.each([
		["./fishcut export", [{ gate: "export", project: "/w" }]],
		[
			"./fishcut --project /p --json speech synthesize --params '{}'",
			[{ gate: "speech.synthesize", project: "/p" }],
		],
		[
			"cd /p && ./fishcut publish upload youtube --approve h",
			[{ gate: "publish.upload", project: "/p" }],
		],
		[
			"FOO=1 /r/fishcut job export.render --wait",
			[{ gate: "export", project: "/w" }],
		],
		[
			"bun apps/cli/main.ts --project=rel export",
			[{ gate: "export", project: "/w/rel" }],
		],
		["export FOO=1; ./fishcut show", []],
		["./fishcut bundle export", []],
		["./fishcut export-public /tmp/x", []],
		['grep "speech synthesize" README.md', []],
		["./fishcut speech align --wait", []],
		["./fishcut stage check --for export", []],
		// the frames of the draft are the visual check's evidence, drawn before any gate opens (#1653)
		["./fishcut frames --segments --wait", []],
		["./fishcut --project /p job frames.render --wait", []],
		["./fishcut export --help", []],
		[
			"for p in a b; do ./fishcut export --project /p; done",
			[{ gate: "export", project: "/p" }],
		],
		["if true; then ./fishcut export; fi", [{ gate: "export", project: "/w" }]],
		[
			"python3 ~/s/fishcut/scripts/fishcut.py run --repo /r -- speech synthesize --project /p",
			[{ gate: "speech.synthesize", project: "/p" }],
		],
		[
			"python3 /s/scripts/fishcut.py run --repo /r -- export",
			[{ gate: "export", project: "/r" }],
		],
		["python3 /s/scripts/fishcut.py run --repo /r -- show", []],
		[
			"./fishcut publish upload ch --file v.mp4 --approve h",
			[
				{
					gate: "publish.upload",
					project: "/w",
					file: { given: "v.mp4", cwd: "/w" },
				},
			],
		],
		[
			"cd /p && ./fishcut publish upload ch --file=a.mp4 --file '/x/a b.mp4'",
			[
				{
					gate: "publish.upload",
					project: "/p",
					file: { given: "/x/a b.mp4", cwd: "/p" },
				},
			],
		],
		[
			"python3 /s/scripts/fishcut.py run --repo /r -- publish upload ch --file v.mp4 --project /p",
			[
				{
					gate: "publish.upload",
					project: "/p",
					file: { given: "v.mp4", cwd: "/r" },
				},
			],
		],
		// publish reads an empty --file as none
		[
			'./fishcut publish upload ch --file ""',
			[{ gate: "publish.upload", project: "/w" }],
		],
		// `job` ignores --file and sends --params: judged as a command with no file
		[
			"./fishcut job publish.upload --file v.mp4",
			[{ gate: "publish.upload", project: "/w" }],
		],
		["./fishcut export --file v.mp4", [{ gate: "export", project: "/w" }]],
		// --params picks the video too (#1905): `file` and `result_file` of publish.upload, in any spelling of the option
		[
			`./fishcut publish upload ch --params '{"file":"renders/a.mp4"}' --approve h`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "file" }],
		],
		[
			`./fishcut publish upload ch --params='{"result_file":{"folder":"renders","name":"a.mp4"}}'`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "result_file" }],
		],
		[
			`./fishcut job publish.upload --params '{"title":"t","file":"a.mp4"}'`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "file" }],
		],
		// `job` ignores --file, so the file --params picks is still the one sent
		[
			`./fishcut job publish.upload --file v.mp4 --params '{"file":"a.mp4"}'`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "file" }],
		],
		// publish upload drops params.file and params.result_file when --file is given: --file is the file judged
		[
			`./fishcut publish upload ch --file v.mp4 --params '{"file":"a.mp4"}'`,
			[
				{
					gate: "publish.upload",
					project: "/w",
					file: { given: "v.mp4", cwd: "/w" },
				},
			],
		],
		// an empty --file is none, so params.file is sent
		[
			`./fishcut publish upload ch --file "" --params '{"file":"a.mp4"}'`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "file" }],
		],
		// the last --params is the one the CLI reads
		[
			`./fishcut publish upload ch --params '{"title":"t"}' --params '{"file":"a.mp4"}'`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "file" }],
		],
		[
			`./fishcut publish upload ch --params '{"file":"a.mp4"}' --params '{"title":"t"}'`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		// a JSON object written out in the command with no file key picks no file; so does no --params, and so does an
		// empty one, which the CLI reads as no params (`values.params ?` in `publish` and `job`)
		[
			`./fishcut publish upload ch --params '{"title":"t","privacy":"private"}'`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut publish upload ch --params "{\\"title\\":\\"t\\"}"`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut publish upload ch --params '{"title":"Only $5 \`now\`"}'`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut publish upload ch --params ''`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut job publish.upload --params ""`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut publish upload ch --params=`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		// a --params with no value is a usage error of the CLI, which sends nothing
		[
			`./fishcut publish upload ch --approve h --params`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		// a value the gate cannot read as a JSON object is blocked: the CLI gets what the shell makes of it (#1905)
		[
			`./fishcut publish upload ch --params '{"file":'`,
			[{ gate: "publish.upload", project: "/w", paramsUnread: '{"file":' }],
		],
		[
			`./fishcut publish upload ch --params '["file"]'`,
			[{ gate: "publish.upload", project: "/w", paramsUnread: '["file"]' }],
		],
		[
			`./fishcut publish upload ch --params null`,
			[{ gate: "publish.upload", project: "/w", paramsUnread: "null" }],
		],
		// the key is what picks the file, whatever its value: a null is the daemon's to refuse, the gate does not read it as none
		[
			`./fishcut publish upload ch --params '{"file":null}'`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "file" }],
		],
		[
			`./fishcut publish upload ch --params '"file"'`,
			[{ gate: "publish.upload", project: "/w", paramsUnread: '"file"' }],
		],
		// shell variables and substitutions: the hook reads the text, the CLI gets what the shell makes of it
		[
			'./fishcut publish upload ch --params "$P"',
			[{ gate: "publish.upload", project: "/w", paramsUnread: "$P" }],
		],
		[
			"./fishcut publish upload ch --params $P --approve h",
			[{ gate: "publish.upload", project: "/w", paramsUnread: "$P" }],
		],
		[
			`./fishcut publish upload ch --params "\${P}"`,
			[{ gate: "publish.upload", project: "/w", paramsUnread: `\${P}` }],
		],
		[
			'./fishcut job publish.upload --params "$P"',
			[{ gate: "publish.upload", project: "/w", paramsUnread: "$P" }],
		],
		[
			'./fishcut publish upload ch --params "$(cat p.json)"',
			[
				{
					gate: "publish.upload",
					project: "/w",
					paramsUnread: "$(cat p.json)",
				},
			],
		],
		// the tokenizer ends a simple command at "(", so the substitution splits into words: what is left is still unread
		[
			"./fishcut publish upload ch --params $(cat p.json) --approve h",
			[{ gate: "publish.upload", project: "/w", paramsUnread: "$" }],
		],
		[
			"./fishcut publish upload ch --params=$(cat p.json) --approve h",
			[{ gate: "publish.upload", project: "/w", paramsUnread: "$" }],
		],
		[
			"./fishcut publish upload ch --params `cat p.json` --approve h",
			[{ gate: "publish.upload", project: "/w", paramsUnread: "`cat" }],
		],
		[
			`./fishcut publish upload ch --params '{"file":"a.mp4"}' --params "$P"`,
			[{ gate: "publish.upload", project: "/w", paramsUnread: "$P" }],
		],
		[
			`./fishcut publish upload ch --params "$P" --params '{"title":"t"}'`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		// a variable or a backslash inside a double-quoted JSON object: a JSON object to the hook, another text to the CLI
		[
			'./fishcut publish upload ch --params "{\\"title\\":\\"$T\\"}"',
			[
				{
					gate: "publish.upload",
					project: "/w",
					paramsUnread: '{"title":"$T"}',
				},
			],
		],
		[
			'./fishcut publish upload ch --params "{\\"title\\":\\"`id`\\"}"',
			[
				{
					gate: "publish.upload",
					project: "/w",
					paramsUnread: '{"title":"`id`"}',
				},
			],
		],
		[
			'./fishcut publish upload ch --params "{\\"\\u0066ile\\":\\"a.mp4\\"}"',
			[
				{
					gate: "publish.upload",
					project: "/w",
					paramsUnread: '{"u0066ile":"a.mp4"}',
				},
			],
		],
		// an escaped dollar sign is a literal one; in single quotes nothing is read by the shell and JSON decodes \\u itself
		[
			'./fishcut publish upload ch --params "{\\"title\\":\\"\\$5\\"}"',
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut publish upload ch --params '{"\\u0066ile":"a.mp4"}'`,
			[{ gate: "publish.upload", project: "/w", paramsFile: "file" }],
		],
		// outside quotes the shell expands globs and braces: the word `{"*":"a.mp4"}` read here becomes the name of the
		// file `{"file":"a.mp4"}` when the folder has one, and the CLI then gets a file key
		[
			`./fishcut publish upload ch --params '{"'*'":"a.mp4"}'`,
			[
				{
					gate: "publish.upload",
					project: "/w",
					paramsUnread: '{"*":"a.mp4"}',
				},
			],
		],
		[
			`./fishcut publish upload ch --params '{"a":'[1]'}'`,
			[
				{
					gate: "publish.upload",
					project: "/w",
					paramsUnread: '{"a":[1]}',
				},
			],
		],
		[
			`./fishcut publish upload ch --params {}`,
			[{ gate: "publish.upload", project: "/w", paramsUnread: "{}" }],
		],
		// the same characters in quotes are the text the CLI gets
		[
			`./fishcut publish upload ch --params '{}'`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut publish upload ch --params '{"a":[1,2]}'`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		[
			`./fishcut publish upload ch --params "{\\"a\\":[1,2]}"`,
			[{ gate: "publish.upload", project: "/w" }],
		],
		// --file is the file judged and the CLI drops params.file, so --params is not read
		[
			'./fishcut publish upload ch --file v.mp4 --params "$P"',
			[
				{
					gate: "publish.upload",
					project: "/w",
					file: { given: "v.mp4", cwd: "/w" },
				},
			],
		],
		// `job` reads no --file
		[
			'./fishcut job publish.upload --file v.mp4 --params "$P"',
			[{ gate: "publish.upload", project: "/w", paramsUnread: "$P" }],
		],
		['./fishcut export --params "$P"', [{ gate: "export", project: "/w" }]],
		['./fishcut publish review ch --params "$P"', []],
		// only the gate that sends a video reads those keys; publish review sends nothing and has no gate
		[
			`./fishcut export --params '{"file":"a.mp4"}'`,
			[{ gate: "export", project: "/w" }],
		],
		[`./fishcut publish review ch --params '{"file":"a.mp4"}'`, []],
	])("%s", (command, calls) => {
		expect(gatedCalls(command, "/w", flags)).toEqual(calls);
	});
});

describe("hook scripts", () => {
	function hook(
		script: string,
		input: unknown,
		env: Record<string, string> = { FISHCUT_STAGE_BIN: FISHCUT },
	) {
		const r = spawnSync("bash", [join(HOOKS, script)], {
			input: typeof input === "string" ? input : JSON.stringify(input),
			env: {
				PATH: process.env.PATH ?? "",
				HOME: process.env.HOME ?? "",
				...env,
			},
			encoding: "utf8",
		});
		return { code: r.status, err: r.stderr };
	}
	const bash = (command: string, cwd: string) => ({
		hook_event_name: "PreToolUse",
		tool_name: "Bash",
		tool_input: { command },
		cwd,
	});

	test("a gated command of an unapproved project is blocked with the reason", () => {
		const dir = project();
		const r = hook(
			"stage-gate.sh",
			bash(`./fishcut export --project ${dir}`, temp),
		);
		expect(r.code).toBe(2);
		expect(r.err).toContain("export is blocked");
		expect(r.err).toContain("draft_approval: not started");
		expect(
			hook(
				"stage-gate.sh",
				bash(`cd ${dir} && ./fishcut job speech.synthesize`, temp),
			).code,
		).toBe(2);
	});
	test("after the stages the same command runs", async () => {
		const dir = project();
		await approveAll(dir);
		expect(
			hook("stage-gate.sh", bash("./fishcut speech synthesize --wait", dir))
				.code,
		).toBe(0);
	});
	test.each([
		"./fishcut show",
		"export FOO=1; ./fishcut show",
		"./fishcut bundle export",
		"./fishcut export-public /tmp/x",
		'grep "speech synthesize" README.md',
		"ls exports",
	])("an unrelated command passes: %s", (command) => {
		expect(hook("stage-gate.sh", bash(command, project())).code).toBe(0);
	});
	test("publish upload with a literal --file is judged on that file", async () => {
		const dir = project([]);
		const source = externalVideo();
		const folder = resolve(source, "..");
		writeFileSync(join(folder, "other.mp4"), "other");
		await visualDone(dir);
		expect((await approveVideo(dir, source)).code).toBe(0);
		const env = {
			FISHCUT_STAGE_BIN: FISHCUT,
			FISHCUT_OUTPUT_DIR: join(temp, "hook-results"),
		};
		const upload = (args: string, cwd = temp) =>
			hook(
				"stage-gate.sh",
				bash(`./fishcut publish upload ch ${args} --approve h`, cwd),
				env,
			);
		expect(upload(`--file ${source} --project ${dir}`).code).toBe(0);
		expect(upload(`--file capcut.mp4 --project ${dir}`, folder).code).toBe(0);
		expect(
			hook(
				"stage-gate.sh",
				bash(
					`cd ${folder} && ${FISHCUT} publish upload ch --file capcut.mp4 --project ${dir} --approve h`,
					temp,
				),
				env,
			).code,
		).toBe(0);
		const other = upload(
			`--file ${join(folder, "other.mp4")} --project ${dir}`,
		);
		expect(other.code).toBe(2);
		expect(other.err).toContain("the approval is for another file");
		expect(other.err).toContain("--file <video>");
		const without = upload(`--project ${dir}`);
		expect(without.code).toBe(2);
		expect(without.err).toContain("pass --file");
		const job = hook(
			"stage-gate.sh",
			bash(
				`./fishcut job publish.upload --file ${source} --project ${dir}`,
				temp,
			),
			env,
		);
		expect(job.code).toBe(2);
		expect(job.err).toContain("pass --file");
	});
	test("--params that picks the video to publish is blocked: the file is given with --file (#1905)", () =>
		withResultsRoot(async () => {
			const dir = project();
			await approveAll(dir);
			const renders = projectOutputFolder(dir, "renders");
			mkdirSync(renders, { recursive: true });
			const fresh = join(renders, "fresh.mp4");
			writeFileSync(fresh, "mp4");
			utimesSync(fresh, new Date(), new Date(Date.now() + 5000));
			const env = {
				FISHCUT_STAGE_BIN: FISHCUT,
				FISHCUT_OUTPUT_DIR: process.env.FISHCUT_OUTPUT_DIR ?? "",
			};
			const upload = (args: string) =>
				hook("stage-gate.sh", bash(`./fishcut ${args}`, dir), env);
			const picked = `{"file":"fresh.mp4"}`;
			const result = `{"result_file":{"folder":"renders","name":"fresh.mp4"}}`;

			// the document approval covers the newest export, so without --params this upload passes
			expect(upload("publish upload ch --approve h").code).toBe(0);
			expect(upload(`publish upload ch --approve h --params '{}'`).code).toBe(
				0,
			);
			for (const params of [picked, result]) {
				const r = upload(`publish upload ch --approve h --params '${params}'`);
				expect(r.code).toBe(2);
				expect(r.err).toContain("publish.upload is blocked");
				expect(r.err).toContain("--params");
				expect(r.err).toContain(Object.keys(JSON.parse(params))[0] as string);
				expect(r.err).toContain("Give the file with --file <video>");
			}
			const job = upload(`job publish.upload --params '${picked}'`);
			expect(job.code).toBe(2);
			expect(job.err).toContain("job publish.upload takes no --file");
			// `job` reads no --file, so naming one beside --params does not make the upload judged
			expect(
				upload(`job publish.upload --file ${fresh} --params '${picked}'`).code,
			).toBe(2);
			expect(
				upload(`publish upload ch --file "" --params '${picked}'`).code,
			).toBe(2);
			expect(
				upload(
					`publish upload ch --approve h --at 2999-01-01 --params='${picked}'`,
				).code,
			).toBe(2);

			// --file is the file the CLI sends (it drops the file --params picks), so the gate judges it
			expect(
				upload(`publish upload ch --file ${fresh} --params '${picked}'`).code,
			).toBe(0);
			const stale = join(renders, "stale.mp4");
			writeFileSync(stale, "mp4");
			utimesSync(stale, new Date(0), new Date(0));
			const old = upload(
				`publish upload ch --file ${stale} --params '${picked}'`,
			);
			expect(old.code).toBe(2);
			expect(old.err).toContain("older than the draft_approval");
			// other params pick no file, and an empty --params is none
			expect(
				upload(`publish upload ch --params '{"title":"t","privacy":"private"}'`)
					.code,
			).toBe(0);
			expect(upload(`publish upload ch --params ''`).code).toBe(0);
			// --params the hook cannot read as a JSON object is blocked (#1905): the shell may make a file key of it
			for (const params of [
				"'not json'",
				'"$P"',
				"$(cat p.json)",
				"'[]'",
				"null",
			]) {
				const r = upload(`publish upload ch --approve h --params ${params}`);
				expect(r.code).toBe(2);
				expect(r.err).toContain("publish.upload is blocked");
				expect(r.err).toContain("is not a JSON object");
				expect(r.err).toContain("Write --params as a JSON object");
			}
			const jobVariable = upload(`job publish.upload --params "$P"`);
			expect(jobVariable.code).toBe(2);
			expect(jobVariable.err).toContain("job publish.upload takes no --file");
			// --file is the file judged and the CLI drops what --params picks
			expect(
				upload(`publish upload ch --file ${fresh} --params "$P"`).code,
			).toBe(0);
			// only the gate that sends a video reads --params
			expect(upload(`export --params "$P"`).code).toBe(0);
		}));
	// The gate holds only for a call whose project the hook finds (`--project`, `cd`, the hook's cwd): with no
	// document.json there it says "not checked" and lets the command run, and --params is not read either (#1905).
	test("outside a project folder a publish upload is not checked, whatever its --params", () => {
		for (const command of [
			`./fishcut job publish.upload --params "$P"`,
			`./fishcut job publish.upload --params '{"file":"a.mp4"}'`,
			`./fishcut publish upload ch --project "$PJ" --params "$P"`,
			`./fishcut publish upload ch --params '{"file":"a.mp4"}'`,
		]) {
			const r = hook("stage-gate.sh", bash(command, temp));
			expect(r.code).toBe(0);
			expect(r.err).toContain("publish.upload not checked");
			expect(r.err).toContain("has no document.json");
		}
	});
	test("a broken stages.json blocks", () => {
		const dir = project();
		writeFileSync(join(dir, "stages.json"), "[]");
		expect(hook("stage-gate.sh", bash("./fishcut export", dir)).code).toBe(2);
	});
	test("broken hook input blocks instead of failing open", () => {
		expect(hook("stage-gate.sh", "not json fishcut export").code).toBe(2);
		expect(hook("stage-gate.sh", "").code).toBe(2);
		expect(hook("stage-gate.sh", "").err).toContain(
			"could not read hook input",
		);
		expect(hook("stage-gate.sh", bash("./fishcut export", temp)).code).toBe(0);
		const none = hook("stage-gate.sh", bash("./fishcut export", project()), {
			PATH: "/usr/bin:/bin",
		});
		expect(none.code).toBe(0);
		expect(none.err).toContain("no fishcut checkout found");
	});
	test("the fishcut a command names by absolute path is found without settings", () => {
		const dir = project();
		expect(hook("stage-gate.sh", bash(`${FISHCUT} export`, dir), {}).code).toBe(
			2,
		);
	});
	test("the checkout the skill entry names is found too", () => {
		const dir = project();
		const command = `python3 /s/scripts/fishcut.py run --repo ${ROOT} -- export --project ${dir}`;
		expect(hook("stage-gate.sh", bash(command, temp), {}).code).toBe(2);
	});
	test("a Write or Edit of a project's stages.json is refused, others pass", () => {
		const dir = project();
		const write = (tool: string, path: string) => ({
			tool_name: tool,
			tool_input: { file_path: path, content: "{}" },
			cwd: dir,
		});
		const r = hook(
			"stages-json-guard.sh",
			write("Write", join(dir, "stages.json")),
		);
		expect(r.code).toBe(2);
		expect(r.err).toContain("stage start, done or approve");
		expect(
			hook("stages-json-guard.sh", write("Edit", "stages.json")).code,
		).toBe(2);
		expect(
			hook("stages-json-guard.sh", write("Write", join(temp, "stages.json")))
				.code,
		).toBe(0);
		expect(
			hook("stages-json-guard.sh", write("Edit", join(dir, "brief.md"))).code,
		).toBe(0);
	});
});

describe("CLI stage gate enforcement (#2481)", () => {
	const missingSocket = () => join(temp, `no-daemon-${++n}.sock`);

	test("speech synthesize, export, publish upload and job equivalents exit 2 when blocked without touching the daemon", async () => {
		const dir = project();
		const socket = missingSocket();
		for (const [args, gate, stage] of [
			[["speech", "synthesize"], "speech.synthesize", "script_approval"],
			[["job", "speech.synthesize"], "speech.synthesize", "script_approval"],
			[["export"], "export", "visual_check"],
			[["job", "export.render"], "export", "visual_check"],
			[
				["publish", "upload", "Main", "--approve", "0".repeat(64)],
				"publish.upload",
				"visual_check",
			],
			[["job", "publish.upload"], "publish.upload", "visual_check"],
		] as const) {
			const human = await cli([
				"--project",
				dir,
				"--no-start",
				"--socket",
				socket,
				...args,
			]);
			expect(human.code, `${args.join(" ")}: ${human.out} ${human.err}`).toBe(
				2,
			);
			expect(human.out).toBe("");
			expect(human.err).toContain(`blocked ${gate}`);
			expect(human.err).toContain(stage);
			expect(human.err).toContain("stage status");

			const asJson = await cli([
				"--project",
				dir,
				"--no-start",
				"--socket",
				socket,
				"--json",
				...args,
			]);
			expect(asJson.code).toBe(2);
			const parsed = JSON.parse(asJson.out);
			expect(parsed.ok).toBe(false);
			expect(parsed.error.code).toBe("stage_blocked");
			expect(parsed.error.details).toMatchObject({
				project: dir,
				gate,
				allowed: false,
			});
			expect(
				parsed.error.details.blocked.some(
					(b: { stage: string }) => b.stage === stage,
				),
			).toBe(true);
		}
	});

	test("--skip-stage-check allows gated commands past the gate and is rejected on non-gated commands", async () => {
		const dir = project();
		const socket = missingSocket();
		for (const args of [
			["speech", "synthesize"],
			["job", "speech.synthesize"],
			["export"],
			["job", "export.render"],
			["publish", "upload", "Main", "--approve", "0".repeat(64)],
			["job", "publish.upload"],
		]) {
			const r = await cli([
				"--project",
				dir,
				"--no-start",
				"--socket",
				socket,
				"--json",
				"--skip-stage-check",
				...args,
			]);
			expect(r.code, `${args.join(" ")}: ${r.out} ${r.err}`).toBe(1);
			expect(JSON.parse(r.out).error.code).toBe("daemon_unavailable");
		}
		for (const args of [
			["show"],
			["speech", "align"],
			["publish", "review", "Main"],
			["frames"],
		]) {
			const r = await cli([
				"--project",
				dir,
				"--no-start",
				"--socket",
				socket,
				"--json",
				"--skip-stage-check",
				...args,
			]);
			expect(r.code).toBe(1);
			expect(JSON.parse(r.out).error.code).toBe("usage");
		}
	});

	test("satisfying the required stages allows gated commands past the gate without --skip-stage-check", async () => {
		const dir = project();
		const socket = missingSocket();
		const oldOut = process.env.FISHCUT_OUTPUT_DIR;
		try {
			process.env.FISHCUT_OUTPUT_DIR = join(temp, "cli-gate-out");
			await approveAll(dir);
			// speech synthesize & export pass the gate now (and reach daemon_unavailable)
			for (const args of [
				["speech", "synthesize"],
				["job", "speech.synthesize"],
				["export"],
				["job", "export.render"],
			]) {
				const r = await cli([
					"--project",
					dir,
					"--no-start",
					"--socket",
					socket,
					"--json",
					...args,
				]);
				expect(r.code, `${args.join(" ")}: ${r.out} ${r.err}`).toBe(1);
				expect(JSON.parse(r.out).error.code).toBe("daemon_unavailable");
			}
			// publish.upload is still blocked until an export newer than draft_approval exists
			const beforeExport = await cli([
				"--project",
				dir,
				"--no-start",
				"--socket",
				socket,
				"--json",
				"publish",
				"upload",
				"Main",
				"--approve",
				"0".repeat(64),
			]);
			expect(beforeExport.code).toBe(2);
			expect(JSON.parse(beforeExport.out).error.code).toBe("stage_blocked");

			const renders = projectOutputFolder(dir);
			mkdirSync(renders, { recursive: true });
			const mp4 = join(renders, "final.mp4");
			writeFileSync(mp4, "mp4");
			const future = new Date(Date.now() + 10_000);
			utimesSync(mp4, future, future);

			for (const args of [
				["publish", "upload", "Main", "--approve", "0".repeat(64)],
				[
					"publish",
					"upload",
					"Main",
					"--approve",
					"0".repeat(64),
					"--file",
					mp4,
				],
				["job", "publish.upload"],
			]) {
				const r = await cli([
					"--project",
					dir,
					"--no-start",
					"--socket",
					socket,
					"--json",
					...args,
				]);
				expect(r.code, `${args.join(" ")}: ${r.out} ${r.err}`).toBe(1);
				expect(JSON.parse(r.out).error.code).toBe("daemon_unavailable");
			}

			// publish.upload with --params picking a file and no --file is blocked
			const paramsFile = await cli([
				"--project",
				dir,
				"--no-start",
				"--socket",
				socket,
				"--json",
				"publish",
				"upload",
				"Main",
				"--approve",
				"0".repeat(64),
				"--params",
				'{"file":"renders/final.mp4"}',
			]);
			expect(paramsFile.code).toBe(2);
			expect(JSON.parse(paramsFile.out).error.code).toBe("stage_blocked");
		} finally {
			if (oldOut === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
			else process.env.FISHCUT_OUTPUT_DIR = oldOut;
		}
	});
});
