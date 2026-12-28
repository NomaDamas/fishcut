// `capcut caption generate` (#1716): the 자동 자막 job on a draft's draft project through the CLI. The fake transcriber
// (FISHCUT_PROVIDER_MODULES, words from FISHCUT_FAKE_TRANSCRIPT) "hears" the same words in every file. The commands name
// this file's own data folder (--data-dir): the daemon the CLI starts there inherits both, while the shared one of
// capcut-edit-env.ts may already run without them (a run of many test files). All values plainly fake (synthetic
// drafts, fake media bytes).
import "./capcut-edit-env.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { draftToDocument, NAMESPACE_FILE } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { mediaByStat, thisMacCache } from "@fishcut/core/capcut/draft-sync";
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { frameAtUs, frameStartUs } from "@fishcut/core/planner";
import { stopDaemon } from "../src/capcut-edit/history.ts";
import { run } from "../src/cli.ts";
import { REPO } from "./helpers.ts";

/** The fake transcriber, the first words, lsof on a busy machine. */
const SLOW = 90_000;
const temp = realpathSync(mkdtempSync(join("/tmp", "fc-caption-gen.")));
const dataDir = join(temp, "data");

const w = (text: string, from: number, to: number) => ({
	text,
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
const transcript = join(temp, "words.json");
writeFileSync(
	transcript,
	JSON.stringify([
		w("잘린", 0.2, 0.6),
		w("안녕하세요.", 1.2345, 1.71),
		w("오늘은", 1.9012, 2.3),
		w("자막을", 2.31, 2.777),
		w("만듭니다.", 2.8, 3.2),
		w("다음", 3.4, 3.6),
	]),
);
// only while this file runs: test files share one process, and a later file's daemon must not get the fake
const FAKE_ENV = {
	FISHCUT_PROVIDER_MODULES: join(
		REPO,
		"packages/core/providers/test/fake-transcribe.ts",
	),
	FISHCUT_FAKE_TRANSCRIPT: transcript,
};
const previous = Object.fromEntries(
	Object.keys(FAKE_ENV).map((k) => [k, process.env[k]]),
);
beforeAll(() => Object.assign(process.env, FAKE_ENV));
afterAll(async () => {
	await stopDaemon({ dataDir });
	for (const [k, v] of Object.entries(previous))
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	rmSync(temp, { recursive: true, force: true });
});
const media = join(temp, "media");
mkdirSync(media, { recursive: true });
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
}

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args, "--data-dir", dataDir], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	const text = out.join("\n");
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		json = undefined;
	}
	// biome-ignore lint/suspicious/noExplicitAny: tests read the CLI's JSON
	return { code, out: text, err: err.join("\n"), json: json as any };
}

let n = 0;
/** A copy of synthetic-basic named fishcut-test-*, so it is written in place without --in-place. */
function draft(): string {
	const d = join(temp, "drafts", `fishcut-test-caption-gen-${n++}`);
	cpSync(join(src, "synthetic-basic"), d, { recursive: true });
	return d;
}

/** `@N` of the first track with a 조각 of this kind (video, audio), as `capcut show` lists them. */
async function trackAt(d: string, kind: string): Promise<string> {
	const shown = (await cli(["show", d, "--json"])).json as {
		tracks: { index: number; segments: { kind: string }[] }[];
	};
	const t = shown.tracks.find((x) => x.segments.some((s) => s.kind === kind));
	if (!t) throw new Error(`no track with a ${kind} 조각`);
	return `@${t.index}`;
}

/** The draft as CapCut reads it, without fishcut.json. */
function capcutSide(d: string): VideoDocument {
	const folder = readDraftFolder(d);
	return draftToDocument(
		{
			...folder,
			files: folder.files.filter((f) => f.path !== NAMESPACE_FILE),
		},
		{ media: mediaByStat, cache: thisMacCache() },
	).doc as VideoDocument;
}

/** The words, times and colour of the text 조각 on tracks named 자막, in time order. */
function captions(d: string): [string, number, number, string][] {
	const doc = capcutSide(d);
	return doc.tracks
		.filter((t) => t.name === "자막")
		.flatMap((t) => t.segments)
		.map((s): [string, number, number, string] => {
			const props = doc.assets.find((a) => a.id === s.asset_id)?.props ?? {};
			return [
				String(props.text),
				s.at_us,
				s.at_us + s.duration_us,
				String(props.color),
			];
		})
		.sort((a, b) => a[1] - b[1]);
}

/** CapCut's own files of a draft (fishcut.json aside), as one digest. */
function capcutFiles(d: string): string {
	const out: string[] = [];
	const walk = (dir: string, rel: string) => {
		for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const r = rel === "" ? e.name : `${rel}/${e.name}`;
			if (r === NAMESPACE_FILE) continue;
			if (e.isDirectory()) walk(join(dir, e.name), r);
			else out.push(`${r}:${readFileSync(join(dir, e.name), "base64")}`);
		}
	};
	walk(d, "");
	return createHash("sha256").update(out.join("\n")).digest("hex");
}

const FAKE = ["--model", "fake-transcribe-model", "--language", "ko"];

describe("capcut caption generate (#1716)", () => {
	test(
		"one write, one backup, one history entry: the heard words of the chosen track become CapCut captions; undo takes them back [feature: caption]",
		async () => {
			const d = draft();
			const before = capcutFiles(d);
			const audio = await trackAt(d, "audio");
			const r = await cli([
				"caption",
				"generate",
				d,
				"--track",
				audio,
				...FAKE,
				"--json",
			]);
			expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
			expect(r.json).toMatchObject({
				ok: true,
				command: "capcut caption generate",
				changed: true,
				mode: "in-place",
				verified: true,
				job: { captions: 3, files: 1, pauses_measured: 0, starts_moved: 0 },
			});
			expect(r.json.backup).toEqual(expect.any(String));
			expect(r.json.history.project).toEqual(expect.any(String));
			// the music plays its file from 0 s: the words at their own times, after the draft's own 가짜 자막
			expect(
				captions(d)
					.filter(([words]) => words !== "가짜 자막")
					.map(([words, from, to]) => [words, from, to]),
			).toEqual([
				["잘린 안녕하세요.", 200_000, 1_900_000],
				["오늘은 자막을 만듭니다.", 1_900_000, 3_400_000],
				["다음", 3_400_000, 3_600_000],
			]);
			const info = JSON.parse(readFileSync(join(d, "draft_info.json"), "utf8"));
			expect(
				entriesOf(info, "texts")
					.filter((e) => String(e.content).includes("만듭니다"))
					.map((e) => e.type),
			).toEqual(["subtitle"]);
			// the changes are the new captions (and the 자막 track if it is new), not every 조각 of the draft (#1807)
			expect(
				r.json.changes.filter(
					(c: { node: string; change: string }) =>
						c.node === "segment" && c.change !== "add",
				),
			).toEqual([]);
			expect(
				r.json.changes.filter(
					(c: { node: string; change: string }) =>
						c.node === "segment" && c.change === "add",
				),
			).toHaveLength(3);
			// one entry: one undo gives CapCut's files back byte for byte
			const undo = await cli(["undo", d, "--json"]);
			expect(undo.code).toBe(0);
			expect(undo.json.moved).toEqual(["자동 자막"]);
			expect(
				undo.json.changes.filter(
					(c: { change: string }) => c.change !== "remove",
				),
			).toEqual([]);
			expect(
				undo.json.changes.filter(
					(c: { node: string; change: string }) =>
						c.node === "segment" && c.change === "remove",
				),
			).toHaveLength(3);
			expect(capcutFiles(d)).toBe(before);
			// the lines without --json: the job's line, then the edit's own (backup, history, write)
			const again = await cli([
				"caption",
				"generate",
				d,
				"--track",
				audio,
				...FAKE,
			]);
			expect(again.code).toBe(0);
			expect(again.out).toContain("자동 자막 (job ");
			expect(again.out).toContain(
				"3 captions from 6 heard words in 1 file; 0 starts moved to a pause's end (pauses measured in 0 of 1)",
			);
			expect(again.out).toMatch(/^backup /m);
			expect(again.out).toMatch(/^wrote .*read back: ok\)$/m);
		},
		SLOW,
	);

	test(
		"two speakers: --replace on the first run, the second run's look (caption add's flags) and --max-chars; each run its own backup; the second speaker again with --replace keeps the first",
		async () => {
			const d = draft();
			const [video, audio] = [
				await trackAt(d, "video"),
				await trackAt(d, "audio"),
			];
			const first = await cli([
				"caption",
				"generate",
				d,
				"--track",
				video,
				"--replace",
				...FAKE,
				"--json",
			]);
			expect({ code: first.code, err: first.err }).toEqual({
				code: 0,
				err: "",
			});
			const second = await cli([
				"caption",
				"generate",
				d,
				"--track",
				audio,
				"--max-chars",
				"8",
				"--color",
				"#33CC66",
				"--size",
				"5",
				"--outline-color",
				"#000000",
				"--outline-width",
				"0.05",
				// a value that starts with a dash goes after "=" (parseArgs)
				"--y=-0.36",
				...FAKE,
				"--json",
			]);
			expect({ code: second.code, err: second.err }).toEqual({
				code: 0,
				err: "",
			});
			for (const r of [first, second])
				expect(r.json.backup).toEqual(expect.any(String));
			expect(first.json.backup).not.toBe(second.json.backup);
			const all = captions(d);
			// --replace took the draft's own 가짜 자막 too
			expect(all.some(([words]) => words === "가짜 자막")).toBe(false);
			const green = all.filter(([, , , color]) => color === "#33CC66");
			expect(green.map(([words]) => words)).toEqual([
				"잘린",
				"안녕하세요.",
				"오늘은 자막을",
				"만듭니다.",
				"다음",
			]);
			expect(all.length - green.length).toBe(first.json.job.captions);
			const shown = (await cli(["show", d, "--json"])).json as {
				tracks: { name: string | null; segments: { text?: string }[] }[];
			};
			expect(
				shown.tracks.filter((t) =>
					t.segments.some((s) => s.text === "오늘은 자막을"),
				),
			).toHaveLength(1);
			// CapCut's own fields of a green caption: size 5 and the outline as given
			const info = JSON.parse(readFileSync(join(d, "draft_info.json"), "utf8"));
			const entry = entriesOf(info, "texts").find(
				(e) => JSON.parse(String(e.content)).text === "오늘은 자막을",
			) as { font_size: number; border_width: number; type: string };
			expect(entry.type).toBe("subtitle");
			expect(entry.font_size).toBeCloseTo(5, 6);
			expect(entry.border_width).toBeCloseTo(0.05, 6);
			// the second speaker again with --replace: with --track only the 자막 track this run writes to is emptied
			// (the top one, the second run's), so the first speaker's captions stay
			const firstSpeaker = all.filter(([, , , color]) => color !== "#33CC66");
			const third = await cli([
				"caption",
				"generate",
				d,
				"--track",
				audio,
				"--replace",
				"--color",
				"#3366CC",
				...FAKE,
				"--json",
			]);
			expect({ code: third.code, err: third.err }).toEqual({
				code: 0,
				err: "",
			});
			expect(third.json.job.removed).toBe(green.length);
			const after = captions(d);
			expect(after.filter(([, , , color]) => color === "#33CC66")).toEqual([]);
			expect(after.filter(([, , , color]) => color === "#3366CC")).toHaveLength(
				third.json.job.captions,
			);
			expect(after.filter(([, , , color]) => color !== "#3366CC")).toEqual(
				firstSpeaker,
			);
		},
		SLOW,
	);

	test(
		"--out writes the captions into a new draft and leaves the source as it was",
		async () => {
			const plain = join(temp, "drafts", "plain-for-out");
			cpSync(join(src, "synthetic-basic"), plain, { recursive: true });
			const before = capcutFiles(plain);
			const out = join(temp, "drafts", "plain-for-out-captions");
			const r = await cli([
				"caption",
				"generate",
				plain,
				"--track",
				await trackAt(plain, "audio"),
				"--out",
				out,
				...FAKE,
				"--json",
			]);
			expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
			expect(r.json).toMatchObject({ mode: "new", target: out, backup: null });
			expect(capcutFiles(plain)).toBe(before);
			expect(
				captions(out)
					.map(([words]) => words)
					.filter((words) => words !== "가짜 자막"),
			).toEqual(["잘린 안녕하세요.", "오늘은 자막을 만듭니다.", "다음"]);
		},
		SLOW,
	);

	test(
		"--max-chars 1: one caption per heard word, starting on the frame of its word's start",
		async () => {
			const d = draft();
			const r = await cli([
				"caption",
				"generate",
				d,
				"--track",
				await trackAt(d, "audio"),
				"--max-chars",
				"1",
				...FAKE,
				"--json",
			]);
			expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
			expect(r.json.job).toMatchObject({ heard_words: 6, captions: 6 });
			const doc = capcutSide(d);
			const fps = doc.canvas.fps;
			// the music plays its file from 0 s, so a word's file time is its timeline time
			const heard = JSON.parse(readFileSync(transcript, "utf8")) as {
				text: string;
				start_us: number;
			}[];
			expect(
				captions(d)
					.filter(([words]) => words !== "가짜 자막")
					.map(([words, from]) => [words, from]),
			).toEqual(
				heard.map((x) => [
					x.text,
					frameStartUs(frameAtUs(x.start_us, fps), fps),
				]),
			);
		},
		SLOW,
	);

	test(
		"refused before any transcription: --dry-run, a draft not named fishcut-test-* without --in-place, flags it cannot take, a track the draft lacks",
		async () => {
			const d = draft();
			const plain = join(temp, "drafts", "plain-draft");
			cpSync(join(src, "synthetic-basic"), plain, { recursive: true });
			const before = capcutFiles(d);
			for (const [args, code] of [
				[["--dry-run"], "usage"],
				[["--max-chars", "0"], "usage"],
				[["--max-chars", "2.5"], "usage"],
				[["--outline-color", "#000000"], "usage"],
				[["--color", "blue"], "usage"],
				[["--track", ","], "usage"],
				[["--track", "@99"], "not_found"],
			] as const) {
				const r = await cli([
					"caption",
					"generate",
					d,
					...args,
					...FAKE,
					"--json",
				]);
				expect([args, r.code, r.json?.error?.code]).toEqual([args, 1, code]);
			}
			const r = await cli(["caption", "generate", plain, ...FAKE, "--json"]);
			expect([r.code, r.json?.error?.code]).toEqual([1, "usage"]);
			expect(capcutFiles(d)).toBe(before);
		},
		SLOW,
	);
});
