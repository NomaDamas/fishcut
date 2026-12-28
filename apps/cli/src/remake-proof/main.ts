import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isUserFolder } from "../capcut-proof/ac-2-env.ts";
import {
	runProof,
	spawnRunner,
	stamp as stampOf,
} from "../capcut-proof/run.ts";
import type { AcEntry } from "../capcut-proof/types.ts";
import { calibrate, writeThresholds } from "./calibrate.ts";
import type { RemakeSettings } from "./context.ts";
import { mediaRoot, readManifest } from "./refs.ts";
import { remakeRegistry } from "./registry.ts";

// `bash scripts/remake-proof/run.sh [--ac N]... [--ref R1] [--calibrate] [--skip-proof] [--json]` ends here, with
// the throwaway daemon already up (run.sh) and its variables in the environment.

const ROOT = resolve(import.meta.dir, "../../../..");
const THRESHOLDS = "scripts/remake-proof/thresholds.json";

export async function main(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
	const { values } = parseArgs({
		args: [...argv],
		options: {
			ac: { type: "string", multiple: true },
			ref: { type: "string", multiple: true },
			calibrate: { type: "boolean" },
			json: { type: "boolean" },
			"skip-proof": { type: "boolean" },
			"run-dir": { type: "string" },
		},
	});
	const only = (values.ac ?? []).map((a) => Number(a.replace(/^ac-/i, "")));
	if (only.some((n) => !Number.isInteger(n))) {
		console.error("--ac takes an item number such as 2");
		return 2;
	}
	for (const key of [
		"FISHCUT_DATA_DIR",
		"FISHCUT_PROJECTS_DIR",
		"FISHCUT_SOCKET",
	]) {
		const v = env[key];
		if (!v) {
			console.error(
				`${key} is not set: run through bash scripts/remake-proof/run.sh (it starts the throwaway daemon)`,
			);
			return 2;
		}
		if (isUserFolder(v)) {
			console.error(`refusing the user's Fishcut folder: ${v}`);
			return 2;
		}
	}
	const refsDir = mediaRoot(ROOT, env);
	const all = readManifest(ROOT);
	const wanted = values.ref?.map((r) => r.toUpperCase());
	const refs = wanted ? all.filter((r) => wanted.includes(r.id)) : all;
	const stamp = values["run-dir"]
		? (values["run-dir"].split("/").pop() as string)
		: stampOf(new Date());
	const runDir = join(ROOT, ".remake-proof", stamp);
	const lock =
		env.FISHCUT_PROOF_HEAVY_LOCK !== undefined
			? env.FISHCUT_PROOF_HEAVY_LOCK
			: join(ROOT, "scripts/proof/lib/with-heavy-lock.sh");
	const settings: RemakeSettings = {
		root: ROOT,
		runDir,
		run: spawnRunner,
		env: Object.fromEntries(
			Object.entries(env).filter(
				(e): e is [string, string] => e[1] !== undefined,
			),
		),
		refsDir,
		refs,
		stub: env.REMAKE_STUB === "1",
		calibrate: values.calibrate === true,
		skipProof: values["skip-proof"] === true,
		thresholdsFile: join(ROOT, THRESHOLDS),
		heavy: lock && existsSync(lock) ? [lock] : [],
	};
	let live: RemakeSettings = settings;
	const extra: string[] = [];
	let calibrationOk = true;
	if (settings.calibrate) {
		const first = refs[0];
		if (!first) {
			console.error("no reference to calibrate on");
			return 2;
		}
		const c = await calibrate(settings, first.id);
		if ("problem" in c) {
			extra.push(`CALIBRATE FAIL ${c.problem}`);
			calibrationOk = false;
		} else {
			live = { ...settings, thresholds: c.thresholds };
			writeThresholds(
				settings.thresholdsFile,
				first.id,
				c,
				settings.stub,
				new Date().toISOString(),
			);
			for (const l of c.log) extra.push(`CALIBRATE ${l}`);
			extra.push(
				`CALIBRATE ${c.ok ? "OK" : "FAILED"} reference=${first.id} thresholds=${JSON.stringify(c.thresholds)} written=${THRESHOLDS}`,
			);
			calibrationOk = c.ok;
		}
	}
	const infos: string[] = [];
	const registry: AcEntry[] = remakeRegistry(live).map((e) => ({
		...e,
		check: async (ctx) => {
			const r = await e.check(ctx);
			const info = (r.detail as { info?: string[] } | undefined)?.info;
			if (info) infos.push(...info);
			return r;
		},
	}));
	const report = await runProof({
		root: ROOT,
		only,
		skipProof: settings.skipProof,
		calibrate: settings.calibrate,
		registry,
		dirName: ".remake-proof",
		stampName: stamp,
	});
	if (values.json)
		console.log(JSON.stringify({ ...report, calibration: extra, info: infos }));
	else {
		for (const l of extra) console.log(l);
		for (const r of report.results) console.log(r.line);
		for (const i of new Set(infos)) console.log(i);
		console.log(`report ${report.run_dir}/report.json`);
	}
	return report.passed && calibrationOk ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
