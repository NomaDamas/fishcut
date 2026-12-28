// AC-5 pieces that need no render: the opened-evidence rule, the generation inputs and the reference graph.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	OPENED_FILE,
	readOpenedEvidence,
	recordOpenedEvidence,
	referenceGraph,
	SSIM_MIN,
	WINDOWS,
} from "../src/capcut-proof/ac-5.ts";
import {
	GENERATION_INPUTS,
	generationInputs,
} from "../src/capcut-proof/ac-5-inputs.ts";

const REPO = join(import.meta.dir, "../../..");
const temp = mkdtempSync(join(tmpdir(), "capcut-ac5-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const put = (text: string) => {
	const file = join(temp, OPENED_FILE);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const write = (file: string, text: string) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};

/** A fake repository with two listed inputs (a file and a folder with a skipped subfolder) and one unlisted file. */
const LIST = [
	{ path: "src/recipe.ts", why: "t" },
	{ path: "augment", why: "t", skip: ["fixtures"] },
];
function fakeRepo(): string {
	const root = mkdtempSync(join(temp, "repo-"));
	write(join(root, "src/recipe.ts"), "recipe 1");
	write(join(root, "augment/hf-card/index.html"), "<p>card</p>");
	write(join(root, "src/other.ts"), "not an input");
	return root;
}

describe("generation inputs", () => {
	test("the hash changes when a listed file or a file in a listed folder changes, and not for an unlisted file", () => {
		const root = fakeRepo();
		const first = generationInputs(root, LIST);
		expect(generationInputs(root, LIST)).toEqual(first);
		write(join(root, "src/other.ts"), "changed, but not listed");
		// in a listed folder: a skipped subfolder, a test and a doc are not inputs
		write(join(root, "augment/fixtures/a.json"), "{}");
		write(join(root, "augment/hf-card/card.test.ts"), "test");
		write(join(root, "augment/README.md"), "doc");
		expect(generationInputs(root, LIST).sha256).toBe(first.sha256);
		write(join(root, "src/recipe.ts"), "recipe 2");
		const second = generationInputs(root, LIST);
		expect(second.sha256).not.toBe(first.sha256);
		expect(second.entries.augment).toBe(first.entries.augment);
		write(join(root, "augment/hf-card/index.html"), "<p>card 2</p>");
		expect(generationInputs(root, LIST).entries.augment).not.toBe(
			first.entries.augment,
		);
		// a new file in a listed folder, or a listed path that is gone, counts too
		const before = generationInputs(root, LIST).sha256;
		write(join(root, "augment/three-cube/index.html"), "<p>cube</p>");
		expect(generationInputs(root, LIST).sha256).not.toBe(before);
		rmSync(join(root, "src/recipe.ts"));
		expect(generationInputs(root, LIST).entries["src/recipe.ts"]).toBe(
			"missing",
		);
	});

	test("every listed input exists in this repository", () => {
		const gone = GENERATION_INPUTS.filter(
			(i) => !existsSync(join(REPO, i.path)),
		).map((i) => i.path);
		expect(gone).toEqual([]);
		expect(GENERATION_INPUTS.map((i) => i.path)).toContain(
			"apps/cli/src/capcut-proof/ac-5.ts",
		);
	});
});

describe("opened.json evidence", () => {
	const root = fakeRepo();
	const inputs = generationInputs(root, LIST);
	const capture = join(temp, "shot.png");
	writeFileSync(capture, "screenshot");
	const draft = "fishcut-test-augment";
	const draftDir = join(dirname(join(temp, OPENED_FILE)), draft);
	mkdirSync(draftDir, { recursive: true });
	const timeline = "source draft";
	const info = join(draftDir, "draft_info.json");
	writeFileSync(info, timeline);
	const evidence = {
		screenshot: capture,
		capcut_version: "9.8.0",
		draft,
		draft_sha256: sha(timeline),
		tool: "codex-computer-use",
		inputs_sha256: inputs.sha256,
		inputs: inputs.entries,
	};

	// 7a4fb7d08: a captured opening applies only to the exact production inputs. Mutate
	// every subset of a recipe, a nested implementation file, and a neighboring note.
	test("opening evidence stays valid exactly for unchanged generation inputs", () => {
		for (let mask = 0; mask < 8; mask++) {
			const repo = fakeRepo();
			const original = generationInputs(repo, LIST);
			put(
				JSON.stringify({
					...evidence,
					inputs_sha256: original.sha256,
					inputs: original.entries,
				}),
			);
			const paths = [
				"src/recipe.ts",
				"augment/hf-card/index.html",
				"src/other.ts",
			];
			for (const [i, path] of paths.entries())
				if ((mask & (1 << i)) !== 0) write(join(repo, path), `change ${mask}`);
			expect(readOpenedEvidence(temp, generationInputs(repo, LIST)).ok).toBe(
				(mask & 3) === 0,
			);
		}
	});
	// 860e76293: opening approval binds to the bytes of the shipping ProRes draft.
	test("each capture remains valid only for the matching preserved shipping draft", () => {
		const drafts = [
			"base plus card",
			"base plus cube",
			"base plus card plus cube",
		];
		try {
			for (const captured of drafts) {
				put(JSON.stringify({ ...evidence, draft_sha256: sha(captured) }));
				for (const saved of drafts) {
					writeFileSync(info, saved);
					expect(readOpenedEvidence(temp, inputs).ok).toBe(saved === captured);
				}
			}
		} finally {
			writeFileSync(info, timeline);
		}
	});

	test("missing: the check is pending and names the file", () => {
		const r = readOpenedEvidence(join(temp, "none"), inputs);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.why).toContain("CapCut open check pending");
	});

	test("requires the tested draft hash and a Codex computer use capture", () => {
		for (const override of [
			{ draft: "fishcut-test-other" },
			{ capcut_version: "9.7.1" },
			{ screenshot: temp },
			{ screenshot: join(temp, "gone.png") },
			{ tool: "cua-driver" },
			{ draft_sha256: "0".repeat(64) },
		]) {
			put(JSON.stringify({ ...evidence, ...override }));
			expect(readOpenedEvidence(temp, inputs).ok).toBe(false);
		}
		put("not json");
		expect(readOpenedEvidence(temp, inputs).ok).toBe(false);
		put(JSON.stringify({ screenshot: capture }));
		expect(readOpenedEvidence(temp, inputs).ok).toBe(false);
		put(JSON.stringify(evidence));
		expect(readOpenedEvidence(temp, inputs).ok).toBe(true);
		writeFileSync(info, "saved draft");
		expect(readOpenedEvidence(temp, inputs).ok).toBe(false);
		writeFileSync(info, timeline);
	});

	test("evidence without the generation inputs hash, or with other inputs, is stale and says to reopen", () => {
		const { inputs_sha256: _, inputs: __, ...old } = evidence;
		put(JSON.stringify(old));
		const none = readOpenedEvidence(temp, inputs);
		expect(none.ok).toBe(false);
		if (!none.ok) {
			expect(none.why).toContain("CapCut open check stale");
			expect(none.why).toContain("records no generation inputs hash");
			expect(none.why).toContain("open its draft in CapCut again");
			expect(none.why).toContain("scripts/capcut-proof/record-opened.ts");
		}
		put(JSON.stringify(evidence));
		expect(readOpenedEvidence(temp, inputs).ok).toBe(true);
		write(join(root, "src/recipe.ts"), "the recipe changed");
		const changed = readOpenedEvidence(temp, generationInputs(root, LIST));
		expect(changed.ok).toBe(false);
		if (!changed.ok) {
			expect(changed.why).toContain(
				"generation inputs changed since CapCut opened the draft: src/recipe.ts",
			);
			expect(changed.why).toContain("open its draft in CapCut again");
		}
	});
});

describe("recording the evidence", () => {
	const research = join(temp, "research");
	const run = join(temp, "run");
	const runDraft = join(run, "ac-5/drafts/fishcut-test-augment");
	write(join(runDraft, "draft_info.json"), "the run's draft");
	const shot = join(temp, "open.png");
	writeFileSync(shot, "capture");
	const report = (inputs: unknown, ac = 5) => {
		const file = join(run, `ac-5-${Math.random()}.json`);
		writeFileSync(
			file,
			JSON.stringify({ ac, detail: { draft_path: runDraft, inputs } }),
		);
		return file;
	};

	test("writes the run's inputs hash, and AC-5 then accepts it with those inputs only", () => {
		const inputs = generationInputs(REPO);
		const preserved = join(
			research,
			"capcut-augment/fishcut-test-augment/draft_info.json",
		);
		const args = {
			root: REPO,
			researchDir: research,
			report: report(inputs),
			screenshot: shot,
		};
		// not preserved yet
		expect(() => recordOpenedEvidence(args)).toThrow("missing");
		write(preserved, "some other draft");
		expect(() => recordOpenedEvidence(args)).toThrow(
			"is not the draft of that run",
		);
		write(preserved, "the run's draft");
		expect(() =>
			recordOpenedEvidence({ ...args, screenshot: "open.png" }),
		).toThrow("absolute path");
		const written = recordOpenedEvidence(args);
		expect(written.inputs_sha256).toBe(inputs.sha256);
		expect(written.draft_sha256).toBe(sha("the run's draft"));
		const file = join(research, OPENED_FILE);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(written);
		expect(readOpenedEvidence(research, inputs).ok).toBe(true);
		expect(
			readOpenedEvidence(research, { ...inputs, sha256: "0".repeat(64) }).ok,
		).toBe(false);
	});

	test("refuses a report whose inputs differ from now, and a file that is not an AC-5 report", () => {
		const base = { root: REPO, researchDir: research, screenshot: shot };
		const now = generationInputs(REPO);
		const old = {
			sha256: "0".repeat(64),
			entries: { ...now.entries, "apps/cli/src/capcut-proof/ac-5.ts": "old" },
		};
		expect(() =>
			recordOpenedEvidence({ ...base, report: report(old) }),
		).toThrow("changed since that run (apps/cli/src/capcut-proof/ac-5.ts)");
		expect(() =>
			recordOpenedEvidence({ ...base, report: report(now, 2) }),
		).toThrow("not the ac-5.json");
		expect(() =>
			recordOpenedEvidence({ ...base, report: report(undefined) }),
		).toThrow("not the ac-5.json");
	});
});

describe("frame check", () => {
	test("the reference puts the clips at the given times; the control shifts both", () => {
		expect(referenceGraph(0)).toContain("setpts=PTS+1/TB");
		expect(referenceGraph(0)).toContain("PTS-STARTPTS+3.5/TB");
		expect(referenceGraph(0.5)).toContain("PTS+1.5/TB");
		expect(referenceGraph(0.5)).toContain("PTS-STARTPTS+4/TB");
	});

	test("two windows hold a clip, three do not, and none touches a clip edge", () => {
		expect(WINDOWS.filter((w) => w.clip).map((w) => w.id)).toEqual([
			"hf",
			"three",
		]);
		const edges = [1, 3, 3.5, 5];
		for (const w of WINDOWS)
			for (const e of edges) expect(e > w.from && e < w.to).toBe(false);
		expect(SSIM_MIN).toBeGreaterThan(0.9);
	});
});
