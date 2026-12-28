import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	compareHelp,
	loadRefData,
	normaliseHelp,
	type RefData,
	scanText,
	scanTree,
	selected,
} from "../lib/one-editor-check.ts";
import { cleanTemps, REPO_ROOT, sh, tempDir } from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

const DATA = loadRefData();

describe("AC-11 reference editor reference patterns (fixtures/reference-editor-refs.json)", () => {
	for (const p of DATA.patterns) {
		test(`${p.id}: the sample hits, the control does not`, () => {
			const hit = scanText("x.md", p.sample, [p]);
			expect(hit.length).toBeGreaterThan(0);
			expect(scanText("x.md", p.control, [p])).toEqual([]);
			// the control is clean for every pattern, not only its own
			expect(scanText("x.md", p.control, DATA.patterns)).toEqual([]);
		});
	}

	test("a quoted (history) line is not a reference", () => {
		const p = DATA.patterns[0] as RefData["patterns"][number];
		expect(scanText("x.md", `> ${p.sample}`, [p])).toEqual([]);
	});

	test("hits carry path, line, pattern id and the match", () => {
		const hits = scanText(
			"docs/a.md",
			"첫 줄\n서버는 `editor/README.md`, 실행은 `./fishcut edit demo`\n",
			DATA.patterns,
		);
		expect(hits.map((h) => `${h.path}:${h.line}: ${h.id} ${h.match}`)).toEqual([
			"docs/a.md:2: editor-dir `editor/",
			"docs/a.md:2: fishcut-editor-command ./fishcut edit",
		]);
	});

	test("file selection: Markdown in, research/, projects/, decisions and GOAL.md out", () => {
		for (const ok of [
			"AGENTS.md",
			"README.md",
			"docs/architecture/c4.md",
			".agents/skills/fishcut/SKILL.md",
			"apps/web/README.md",
			"docs/private/README.md",
		])
			expect(selected(ok, DATA.files)).toBe(true);
		for (const no of [
			"research/2026/x.md",
			"projects/demo/brief.md",
			"docs/decisions.md",
			"docs/decisions/2026-10.md",
			"docs/private/decisions/2026-10.md",
			"GOAL.md",
			"goal-evidence/a.md",
			"apps/web/node_modules/x/README.md",
			"apps/cli/main.ts",
		])
			expect(selected(no, DATA.files)).toBe(false);
	});
});

describe("AC-11 tree scan on a sample repository and its control", () => {
	async function repo(files: Record<string, string>): Promise<string> {
		const dir = tempDir();
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(join(dir, path, ".."), { recursive: true });
			writeFileSync(join(dir, path), text);
		}
		await sh(["git", "-C", dir, "init", "-q"]);
		return dir;
	}

	test("sample: docs that send readers to the reference editors are found, excluded files are not", async () => {
		const dir = await repo({
			"AGENTS.md": "서버, 화면, HTTP는 `editor/README.md`\n",
			".agents/skills/fishcut/SKILL.md":
				"`./fishcut editor` 순서로 이어받는다\n",
			"docs/decisions.md": "2026-10-01: post, hf, short 편집기를 정했다\n",
			"research/old.md": "`editor/README.md`\n",
		});
		const hits = await scanTree(dir, DATA);
		expect(hits.map((h) => `${h.path}:${h.line}: ${h.id}`)).toEqual([
			".agents/skills/fishcut/SKILL.md:1: fishcut-editor-command",
			"AGENTS.md:1: editor-dir",
		]);
	});

	test("control: a tree that names only the current apps is clean", async () => {
		const dir = await repo({
			"AGENTS.md": "current CLI는 `apps/cli/README.md`, 화면은 `apps/web`\n",
			"README.md": "내보내기는 `./fishcut export`\n",
		});
		expect(await scanTree(dir, DATA)).toEqual([]);
	});
});

describe("AC-11 ./fishcut help vs the current CLI", () => {
	test("program names are normalised", () => {
		expect(
			normaliseHelp("  bun apps/cli/main.ts <command>  \n", [
				"bun apps/cli/main.ts",
				"./fishcut",
			]),
		).toBe("<cli> <command>");
	});

	function shim(body: string): string {
		const dir = tempDir();
		const file = join(dir, "fishcut");
		writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
		chmodSync(file, 0o755);
		return file;
	}

	test("sample: a ./fishcut that runs the current CLI has the same help; control: another program differs", async () => {
		const data: RefData = {
			...DATA,
			help: { ...DATA.help, commands: [[], ["create"]] },
		};
		const same = await compareHelp(
			REPO_ROOT,
			data,
			shim(`exec bun '${REPO_ROOT}/apps/cli/main.ts' "$@"`),
		);
		expect(same.map((r) => r.same)).toEqual([true, true]);
		const other = await compareHelp(
			REPO_ROOT,
			data,
			shim('echo "usage: fishcut [-h]"'),
		);
		expect(other.map((r) => r.same)).toEqual([false, false]);
		expect(other[0]?.why).toContain('prints "usage: fishcut [-h]"');
	});

	test("the repository's ./fishcut, whose help names the path it was run by or fishcut (#2248), has the current CLI's help", async () => {
		const data: RefData = {
			...DATA,
			help: { ...DATA.help, commands: [[]] },
		};
		const fishcut = join(REPO_ROOT, "fishcut");
		expect(
			(await compareHelp(REPO_ROOT, data, fishcut)).map((r) => r.same),
		).toEqual([true]);
		// `fishcut` on PATH is this checkout's ./fishcut: its help says `fishcut <command>`
		const bins = tempDir();
		symlinkSync(fishcut, join(bins, "fishcut"));
		const path = process.env.PATH;
		process.env.PATH = `${bins}:${path}`;
		try {
			expect(
				(await compareHelp(REPO_ROOT, data, fishcut)).map((r) => r.same),
			).toEqual([true]);
		} finally {
			process.env.PATH = path;
		}
		for (const name of [fishcut, "fishcut"])
			expect(
				normaliseHelp(`  ${name} <command>\n`, [
					...DATA.help.program_names,
					fishcut,
					"fishcut",
				]),
			).toBe("<cli> <command>");
	});
});

describe("checks/ac-11.sh through the runner (help and the AC-3 flow through ./fishcut)", () => {
	const shim = (body: string) => {
		const dir = tempDir();
		const file = join(dir, "fishcut");
		writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
		chmodSync(file, 0o755);
		return file;
	};
	const ac11 = (fishcut: string) =>
		sh(["bash", join(REPO_ROOT, "scripts/proof.sh"), "11"], {
			FISHCUT_AC11_FISHCUT: fishcut,
			FISHCUT_AC11_PARTS: "help flow",
			FISHCUT_PROOF_HEAVY_LOCK: "",
		});

	test("sample: a ./fishcut that is the current CLI passes help and the fake-speech AC-3 flow (style check)", async () => {
		const r = await ac11(shim(`exec bun '${REPO_ROOT}/apps/cli/main.ts' "$@"`));
		expect(r.stdout.trim()).toBe(
			"PASS AC-11 one editor: passed 2/2 selected checks (partial run: help flow)",
		);
	});

	test("control: a ./fishcut that is another program fails both parts", async () => {
		const r = await ac11(shim('echo "usage: fishcut [-h]"; exit 2'));
		expect(r.code).not.toBe(0);
		expect(r.stdout.trim()).toStartWith(
			"FAIL AC-11 2/2 parts fail (partial run: help flow); first: 5/5 ./fishcut help texts differ",
		);
	});
});
