import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	type AnalysisRecord,
	readAnalysisRecord,
} from "@fishcut/core/providers";

// Where the harness gets a reference's 분석 기록 (the real type from packages/core/providers/reference/analysis-record.ts):
//   1. `<dir>/<id>.record.json`      a saved record (`./fishcut reference record <id> --json` prints `{ok, record}`)
//   2. `FISHCUT_REMAKE_BUNDLE_<ID>`  or `<dir>/<id lower>-rea/`: a rea-video 분석 묶음 read with readAnalysisRecord
// <dir> is `FISHCUT_REMAKE_ANALYSIS_DIR`, default the media root's sibling `analysis/`. The bundle's `stems/music.wav` is
// the reference's 배경음 stem the BGM metric compares against.

export type { AnalysisRecord };

export interface LoadedAnalysis {
	readonly record: AnalysisRecord;
	readonly from: string;
	/** rea-video 분석 묶음 folder when there is one (holds stems/). */
	readonly bundle: string | undefined;
}

export function analysisDir(
	refsDir: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): string {
	return resolve(
		env.FISHCUT_REMAKE_ANALYSIS_DIR || join(dirname(refsDir), "analysis"),
	);
}

export function bundleOf(
	id: string,
	dir: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
	const named = env[`FISHCUT_REMAKE_BUNDLE_${id.toUpperCase()}`];
	if (named) return resolve(named);
	const guess = join(dir, `${id.toLowerCase()}-rea`);
	return existsSync(guess) ? guess : undefined;
}

export function loadAnalysis(
	id: string,
	refsDir: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): LoadedAnalysis | { readonly problem: string } {
	const dir = analysisDir(refsDir, env);
	const bundle = bundleOf(id, dir, env);
	const file = join(dir, `${id}.record.json`);
	if (existsSync(file)) {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as {
			record?: AnalysisRecord;
			schema?: string;
		};
		const record = parsed.record ?? (parsed as unknown as AnalysisRecord);
		if (record.schema !== "fishcut.analysis-record")
			return { problem: `${file} is not a fishcut.analysis-record` };
		return { record, from: file, bundle };
	}
	if (bundle) {
		const record = readAnalysisRecord(bundle);
		if (record) return { record, from: bundle, bundle };
	}
	return {
		problem: `no analysis record for ${id}: put ${file} (reference record <id> --json) or a rea-video bundle (FISHCUT_REMAKE_BUNDLE_${id.toUpperCase()}) there`,
	};
}
