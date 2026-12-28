// A 레퍼런스 템플릿 (#2540) against the daemon's own skill checks: `inspectSkill` on the written folder, then
// `installSkill` into a temporary data folder. The record is made up (packages/core/test/synthetic-analysis-record.ts).
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readSkillFile } from "@fishcut/core/skill-file";
import {
	buildReferenceTemplate,
	REFERENCE_TEMPLATE_BASES,
} from "../../../packages/core/templates/reference-template.ts";
import {
	JUDGEMENT,
	SOURCE,
	syntheticRecord,
} from "../../../packages/core/test/synthetic-analysis-record.ts";
import { installSkill } from "../src/skill-install.ts";
import { inspectSkill, readSkills } from "../src/skills.ts";

const temporary: string[] = [];
const folder = () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-reference-template-"));
	temporary.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of temporary.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

// joined by hard cuts, 전환 and whip pans, so the checks see a filled edit point column
function joinedRecord() {
	const record = syntheticRecord();
	const types = ["cut", "blur", "whip_pan"] as const;
	return {
		...record,
		shots: record.shots.map((s, i) =>
			i === 0
				? s
				: {
						...s,
						edit_point: {
							type: types[i % types.length] ?? "cut",
							start_us: s.start_us,
							end_us: s.start_us,
						},
					},
		),
	};
}

function written(base: string, name: string): string {
	const made = buildReferenceTemplate({
		record: joinedRecord(),
		base,
		name,
		judgement: JUDGEMENT,
		source: SOURCE,
	});
	const dir = join(folder(), name);
	for (const [path, body] of Object.entries(made.files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), body);
	}
	return dir;
}

test("a skill made from every base frame passes the skill checks and installs", () => {
	const data = folder();
	for (const base of REFERENCE_TEMPLATE_BASES) {
		const name = `ref-${base}`;
		const dir = written(base, name);
		expect(inspectSkill(name, dir).name).toBe(name);
		expect(installSkill(data, dir).name).toBe(name);
	}
	const catalog = readSkills(data);
	expect(catalog.diagnostics).toEqual([]);
	for (const base of REFERENCE_TEMPLATE_BASES) {
		const name = `ref-${base}`;
		const frame = catalog.templates.frames.find((f) => f.id === name);
		const style = catalog.templates.styles.find((s) => s.id === name);
		if (!frame || !style) throw new Error(`${name} is not in the catalog`);
		expect(
			catalog.templates.textStyles.filter((p) => p.frame === name).length,
		).toBeGreaterThan(0);
		// the source stays with a document made from the template (template_snapshot)
		expect(style.source).toContain(SOURCE.url);
		expect(frame.source).toContain(SOURCE.sha256);
		for (const path of ["references/cuts.md", "references/source.json"])
			expect(readSkillFile(data, name, path).length).toBeGreaterThan(0);
		expect(String(readSkillFile(data, name, "references/cuts.md"))).toContain(
			"blur transition",
		);
	}
});
