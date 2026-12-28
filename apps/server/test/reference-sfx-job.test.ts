// 효과음 맞춤 job (#1429): the checks before any process starts. A folder outside the project is only for the local
// socket, and a 분석 묶음 without an effects stem or without sound events is refused with its reason.
import { afterAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { referenceSfxJob } from "../src/reference-sfx-jobs.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const FIXTURE = join(
	import.meta.dir,
	"../../../packages/core/providers/reference/fixtures/rea-breakdown.synthetic.json",
);
function bundle(opts: { stem: boolean; breakdown?: boolean }): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcutsfxjob."));
	temps.push(dir);
	if (opts.breakdown !== false)
		copyFileSync(FIXTURE, join(dir, "breakdown.json"));
	if (opts.stem) {
		mkdirSync(join(dir, "stems"));
		writeFileSync(join(dir, "stems", "effects.wav"), "x");
	}
	return dir;
}
const project = { dir: "/nowhere", doc: {} } as never;
const prepare = (params: object, local = true) =>
	referenceSfxJob().prepare(project, params as never, { local } as never);
const code = (fn: () => unknown): string => {
	try {
		fn();
	} catch (error) {
		return (error as { body?: { code?: string } }).body?.code ?? String(error);
	}
	return "no error";
};

describe("reference.sfx prepare", () => {
	test("a bundle folder with a stem is accepted for the local socket and gets a run folder", () => {
		const dir = bundle({ stem: true });
		const p = prepare({
			bundle_dir: dir,
			sources: ["local-kit", "capcut-cache"],
		});
		expect(p.worker).toMatchObject({
			bundle_dir: dir,
			stem: join(dir, "stems", "effects.wav"),
			sources: ["local-kit", "capcut-cache"],
		});
		expect(String(p.worker.out)).toMatch(/^analysis\/sfx-match\/bundle-run_/);
	});
	test("refusals: not local, not absolute, both ids, unknown param or source, no breakdown, no stem", () => {
		const ok = bundle({ stem: true });
		expect(code(() => prepare({ bundle_dir: ok }, false))).toBe("local_only");
		expect(code(() => prepare({ bundle_dir: "relative/dir" }))).toBe(
			"bad_params",
		);
		expect(code(() => prepare({ bundle_dir: ok, reference_id: "ref_1" }))).toBe(
			"bad_params",
		);
		expect(code(() => prepare({ bundle_dir: ok, extra: 1 }))).toBe(
			"bad_params",
		);
		expect(code(() => prepare({ bundle_dir: ok, sources: ["nowhere"] }))).toBe(
			"bad_params",
		);
		expect(
			code(() =>
				prepare({ bundle_dir: bundle({ stem: true, breakdown: false }) }),
			),
		).toBe("not_found");
		expect(code(() => prepare({ bundle_dir: bundle({ stem: false }) }))).toBe(
			"no_effects_stem",
		);
	});
});
