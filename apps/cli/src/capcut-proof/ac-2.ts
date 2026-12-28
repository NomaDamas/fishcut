import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveDaemonEnv } from "./ac-2-env.ts";
import {
	CONTROL_NAMES,
	defaultDraftsDir,
	defaultGoldenDir,
	ensureDir,
	goldenState,
	loadManifest,
	loadTestSet,
	Pipeline,
	planControls,
	readDoc,
	sha256File,
} from "./ac-2-pipeline.ts";
import {
	type CompareResult,
	describe,
	evaluate,
	type Failure,
	finalProblems,
	limitsFor,
	limitsInForce,
	loadThresholds,
} from "./ac-2-thresholds.ts";
import type { AcCheck, AcContext } from "./types.ts";

// AC-2: every test draft (testset.json, without unsupported-probe) is imported from the CapCut folder, exported at the
// golden's settings and compared with its CapCut golden; it passes only when every draft has a golden whose manifest
// hash matches and every metric is inside scripts/capcut-proof/thresholds.json. A missing golden is a FAIL, never a skip.
// With --calibrate it also measures the noise floor (the same draft imported and exported twice) and broken
// controls per draft against Fishcut's own render, the numbers the thresholds were chosen from (docs/capcut/thresholds.md).

export interface Flat {
	readonly ssim_mean: number | null;
	readonly ssim_p5: number | null;
	readonly ssim_min: number | null;
	readonly correlation: number | null;
	readonly lsd_db: number | null;
	readonly loudness_diff_lu: number | null;
	readonly duration_diff_s: number | null;
	readonly frames_match: boolean;
	readonly size_match: boolean;
}

export function flat(r: CompareResult): Flat {
	return {
		ssim_mean: r.ssim?.mean ?? null,
		ssim_p5: r.ssim?.p5 ?? null,
		ssim_min: r.ssim?.min ?? null,
		correlation: r.audio?.correlation ?? null,
		lsd_db: r.audio?.spectral?.lsd_db ?? null,
		loudness_diff_lu: r.audio?.loudness?.diff_lu ?? null,
		duration_diff_s: r.video.duration_diff_s,
		frames_match: r.normalise?.frames_match ?? r.video.frames_match,
		size_match: r.video.size_match,
	};
}

/** A threshold miss is still a comparison. Missing or malformed measurements do not count. */
function hasMeasurements(result: CompareResult, metrics: Flat): boolean {
	const audio = result.audio;
	return (
		typeof metrics.size_match === "boolean" &&
		typeof metrics.frames_match === "boolean" &&
		[
			metrics.duration_diff_s,
			metrics.ssim_mean,
			metrics.ssim_p5,
			metrics.ssim_min,
		].every(Number.isFinite) &&
		typeof audio?.present_a === "boolean" &&
		typeof audio.present_b === "boolean" &&
		(!audio.present_a ||
			!audio.present_b ||
			[metrics.correlation, metrics.lsd_db, metrics.loudness_diff_lu].every(
				Number.isFinite,
			))
	);
}

interface DraftReport {
	tag: string;
	status: "ok" | "missing-golden" | "failed" | "error";
	reason?: string;
	render_ms?: number;
	compare_ms?: number;
	metrics?: Flat;
	failures?: { metric: string; text: string }[];
	calibration?: Calibration;
}

interface Calibration {
	noise?: { metrics?: Flat; compare_ms?: number; error?: string };
	controls: {
		name: string;
		not_applicable?: string;
		error?: string;
		metrics?: Flat;
		caught_by?: string[];
		/** The control is outside the limits while the plain render is inside them. */
		caught?: boolean;
		compare_ms?: number;
	}[];
	/** What the controls were measured against: the CapCut golden when there is one, else Fishcut's own render. */
	reference?: "golden" | "fishcut";
}

export const ac2: AcCheck = async (ctx: AcContext) => {
	let thresholds: ReturnType<typeof loadThresholds>;
	let testSet: ReturnType<typeof loadTestSet>;
	try {
		thresholds = loadThresholds(ctx.root);
		testSet = loadTestSet(ctx.root);
	} catch (error) {
		return {
			pass: false,
			summary: error instanceof Error ? error.message : String(error),
		};
	}
	const daemon = await resolveDaemonEnv(ctx.root, process.env, ctx.run);
	if (!daemon.ok) return { pass: false, summary: daemon.problem };

	const draftsDir = defaultDraftsDir();
	const goldenDir = defaultGoldenDir(ctx.root);
	const manifest = loadManifest(goldenDir);
	const pipeline = new Pipeline(ctx.root, ctx.run, daemon.env);
	const targets = testSet.drafts.filter((d) =>
		testSet.compare_with_golden.includes(d.tag),
	);
	if (targets.length === 0 || targets.length !== testSet.expected_compare_count)
		return {
			pass: false,
			summary: `${targets.length} drafts to compare, the test set promises ${testSet.expected_compare_count}`,
		};
	const base = ensureDir(join(ctx.runDir, "ac-2"));
	const reports: DraftReport[] = [];
	const counts = {
		drafts: targets.length,
		rendered: 0,
		compared: 0,
		within_thresholds: 0,
	};
	// tag -> sha256 of each golden this run compared with (the controls record must name the same ones)
	const usedGoldens: Record<string, string> = {};

	for (const d of targets) {
		const report: DraftReport = { tag: d.tag, status: "ok" };
		reports.push(report);
		const draftDir = join(draftsDir, d.name);
		if (!existsSync(join(draftDir, "draft_info.json"))) {
			report.status = "error";
			report.reason = `draft ${d.name} is not in ${draftsDir}`;
			continue;
		}
		const work = ensureDir(join(base, d.tag));
		const project = join(work, "project");
		const render = join(project, "exports", "render.mp4");
		const exported = await pipeline.renderDraft(draftDir, project);
		report.render_ms = exported.ms;
		if (!exported.ok) {
			report.status = "error";
			report.reason = exported.error ?? "render failed";
			continue;
		}
		const movie = statSync(render, { throwIfNoEntry: false });
		if (!movie?.isFile() || movie.size === 0) {
			report.status = "error";
			report.reason = "render produced no movie";
			continue;
		}
		counts.rendered++;
		const golden = goldenState(
			d.tag,
			d.name,
			goldenDir,
			manifest,
			draftsDir,
			sha256File(render),
		);
		if (golden.ok) {
			usedGoldens[d.tag] = String(
				manifest?.find((e) => e.tag === d.tag)?.sha256,
			);
			const cmp = await pipeline.compare(render, golden.file);
			report.compare_ms = cmp.ms;
			if (!cmp.result) {
				report.status = "error";
				report.reason = cmp.error ?? "compare failed";
			} else {
				try {
					report.metrics = flat(cmp.result);
					const measured = hasMeasurements(cmp.result, report.metrics);
					if (measured) counts.compared++;
					const failures: Failure[] = evaluate(
						cmp.result,
						limitsFor(thresholds, d.tag),
					);
					if (failures.length > 0) {
						report.status = "failed";
						report.failures = failures.map((f) => ({
							metric: f.metric,
							text: describe(f),
						}));
					} else if (measured) counts.within_thresholds++;
					else {
						report.status = "error";
						report.reason = "compare gave incomplete or invalid metrics";
					}
				} catch {
					report.status = "error";
					report.reason = "compare gave incomplete or invalid metrics";
				}
			}
		} else {
			report.status = golden.reason.startsWith("missing golden")
				? "missing-golden"
				: "failed";
			report.reason = golden.reason;
		}
		if (ctx.calibrate === true)
			report.calibration = await calibrate(
				pipeline,
				draftDir,
				work,
				render,
				project,
				thresholds,
				d.tag,
				golden.ok ? golden.file : undefined,
				report.status === "ok",
			);
	}

	const missing = reports.filter((r) => r.status === "missing-golden");
	const others = reports.filter(
		(r) => r.status !== "ok" && r.status !== "missing-golden",
	);
	const problems: string[] = [];
	if (missing.length > 0)
		problems.push(`missing golden ${missing.map((r) => r.tag).join(", ")}`);
	for (const r of others)
		problems.push(
			`${r.tag}: ${r.reason ?? (r.failures ?? []).map((f) => f.text).join(", ")}`,
		);
	if (counts.compared !== counts.drafts && problems.length === 0)
		problems.push(
			`only ${counts.compared} of ${counts.drafts} drafts were compared`,
		);
	// limits that are provisional, or whose broken controls were not shown to fail, never pass
	problems.push(
		...finalProblems(ctx.root, thresholds, CONTROL_NAMES, usedGoldens).map(
			(p) => `thresholds: ${p}`,
		),
	);
	if (ctx.calibrate === true) {
		const summary = summarizeCalibration(
			reports,
			thresholds,
			usedGoldens,
		).controls;
		for (const name of CONTROL_NAMES) {
			if (Number(summary[name]?.drafts_measured) === 0)
				problems.push(`control ${name} was measured on no draft`);
			const errors = reports.filter((r) =>
				r.calibration?.controls.some((c) => c.name === name && c.error),
			);
			if (errors.length > 0)
				problems.push(
					`control ${name} failed to run on ${errors.map((r) => r.tag).join(", ")}`,
				);
		}
	}
	for (const r of reports)
		if (r.calibration?.reference === "golden")
			for (const c of r.calibration.controls)
				if (c.caught === false)
					problems.push(`${r.tag}: control ${c.name} not caught by the limits`);
	const spectralMs = reports
		.filter((r) => r.metrics !== undefined)
		.reduce((sum, r) => sum + (r.compare_ms ?? 0), 0);
	const detail = {
		counts,
		daemon_env: daemon.source,
		thresholds_status: thresholds.status,
		golden_dir: goldenDir,
		drafts_dir: draftsDir,
		manifest: manifest === undefined ? "missing" : `${manifest.length} entries`,
		drafts: reports,
		compare_ms_total: spectralMs,
		calibration:
			ctx.calibrate === true
				? summarizeCalibration(reports, thresholds, usedGoldens)
				: undefined,
	};
	if (problems.length > 0)
		return {
			pass: false,
			summary: `${problems.join("; ")} (drafts=${counts.drafts} rendered=${counts.rendered} compared=${counts.compared} within_thresholds=${counts.within_thresholds} thresholds=${thresholds.status})`,
			detail,
		};
	return {
		pass: true,
		summary: `drafts=${counts.drafts} compared=${counts.compared} rendered=${counts.rendered} within_thresholds=${counts.within_thresholds} thresholds=${thresholds.status}`,
		detail,
	};
};

async function calibrate(
	pipeline: Pipeline,
	draftDir: string,
	work: string,
	baseline: string,
	baselineProject: string,
	thresholds: ReturnType<typeof loadThresholds>,
	tag: string,
	golden: string | undefined,
	baselinePasses: boolean,
): Promise<Calibration> {
	const out: Calibration = {
		controls: [],
		reference: golden ? "golden" : "fishcut",
	};
	// noise floor: the same draft taken in and rendered again
	const noiseProject = join(work, "noise");
	const noise = await pipeline.renderDraft(draftDir, noiseProject);
	if (!noise.ok) out.noise = { error: noise.error ?? "" };
	else {
		const cmp = await pipeline.compare(
			baseline,
			join(noiseProject, "exports", "render.mp4"),
		);
		out.noise = cmp.result
			? { metrics: flat(cmp.result), compare_ms: cmp.ms }
			: { error: cmp.error ?? "" };
	}
	const plans = planControls(readDoc(baselineProject));
	for (const plan of plans) {
		const entry: Calibration["controls"][number] = { name: plan.name };
		out.controls.push(entry);
		if (!plan.commands) {
			entry.not_applicable = plan.notApplicable ?? "not applicable";
			continue;
		}
		const project = join(work, `control-${plan.name}`);
		const imported = await pipeline.importDraft(draftDir, project);
		if (!imported.ok) {
			entry.error = imported.error ?? "";
			continue;
		}
		const applied = await pipeline.apply(project, plan.commands);
		if (!applied.ok) {
			entry.error = applied.error ?? "";
			continue;
		}
		const exported = await pipeline.exportProject(
			project,
			"exports/render.mp4",
		);
		if (!exported.ok) {
			entry.error = exported.error ?? "";
			continue;
		}
		const control = join(project, "exports", "render.mp4");
		// a is always a Fishcut render: the control against the golden, or the baseline render against the control
		const cmp = golden
			? await pipeline.compare(control, golden)
			: await pipeline.compare(baseline, control);
		if (!cmp.result) {
			entry.error = cmp.error ?? "";
			continue;
		}
		entry.metrics = flat(cmp.result);
		entry.compare_ms = cmp.ms;
		entry.caught_by = evaluate(cmp.result, limitsFor(thresholds, tag)).map(
			describe,
		);
		// a control must fail the limits that the plain render passes; when the plain render already fails them, a
		// control that fails too shows nothing about the limits (against Fishcut's own render, the plain render is the
		// reference itself)
		entry.caught = entry.caught_by.length > 0 && (!golden || baselinePasses);
	}
	return out;
}

/**
 * The numbers the thresholds are chosen from: the worst noise of any draft and, per control, how far it moved each
 * metric, on how many drafts it was caught and on how many it was measured against a CapCut golden. It also names
 * the limits and the goldens it was measured with: committed as the controls record, it makes limits final only
 * while both are still the ones in force (finalProblems).
 */
function summarizeCalibration(
	reports: readonly DraftReport[],
	thresholds: ReturnType<typeof loadThresholds>,
	goldens: Readonly<Record<string, string>>,
) {
	const worstNoise = {
		ssim_mean_min: Number.POSITIVE_INFINITY,
		ssim_p5_min: Number.POSITIVE_INFINITY,
		ssim_min_min: Number.POSITIVE_INFINITY,
		correlation_min: Number.POSITIVE_INFINITY,
		lsd_db_max: 0,
		loudness_diff_lu_abs_max: 0,
		drafts: 0,
	};
	const controls: Record<string, Record<string, unknown>> = {};
	for (const name of CONTROL_NAMES)
		controls[name] = {
			drafts_measured: 0,
			drafts_caught: 0,
			drafts_against_golden: 0,
			not_applicable: 0,
			ssim_mean_max: Number.NEGATIVE_INFINITY,
			ssim_p5_max: Number.NEGATIVE_INFINITY,
			correlation_max: Number.NEGATIVE_INFINITY,
			lsd_db_min: Number.POSITIVE_INFINITY,
			loudness_diff_lu_abs_min: Number.POSITIVE_INFINITY,
		};
	for (const r of reports) {
		const m = r.calibration?.noise?.metrics;
		if (m) {
			worstNoise.drafts += 1;
			worstNoise.ssim_mean_min = Math.min(
				worstNoise.ssim_mean_min,
				m.ssim_mean ?? 1,
			);
			worstNoise.ssim_p5_min = Math.min(worstNoise.ssim_p5_min, m.ssim_p5 ?? 1);
			worstNoise.ssim_min_min = Math.min(
				worstNoise.ssim_min_min,
				m.ssim_min ?? 1,
			);
			worstNoise.correlation_min = Math.min(
				worstNoise.correlation_min,
				m.correlation ?? 1,
			);
			worstNoise.lsd_db_max = Math.max(worstNoise.lsd_db_max, m.lsd_db ?? 0);
			worstNoise.loudness_diff_lu_abs_max = Math.max(
				worstNoise.loudness_diff_lu_abs_max,
				Math.abs(m.loudness_diff_lu ?? 0),
			);
		}
		for (const c of r.calibration?.controls ?? []) {
			const agg = controls[c.name];
			if (!agg) continue;
			if (c.not_applicable) {
				agg.not_applicable = Number(agg.not_applicable) + 1;
				continue;
			}
			const cm = c.metrics;
			if (!cm) continue;
			agg.drafts_measured = Number(agg.drafts_measured) + 1;
			if (c.caught === true) agg.drafts_caught = Number(agg.drafts_caught) + 1;
			if (r.calibration?.reference === "golden")
				agg.drafts_against_golden = Number(agg.drafts_against_golden) + 1;
			agg.ssim_mean_max = Math.max(
				Number(agg.ssim_mean_max),
				cm.ssim_mean ?? 1,
			);
			agg.ssim_p5_max = Math.max(Number(agg.ssim_p5_max), cm.ssim_p5 ?? 1);
			agg.correlation_max = Math.max(
				Number(agg.correlation_max),
				cm.correlation ?? 1,
			);
			agg.lsd_db_min = Math.min(Number(agg.lsd_db_min), cm.lsd_db ?? 0);
			agg.loudness_diff_lu_abs_min = Math.min(
				Number(agg.loudness_diff_lu_abs_min),
				Math.abs(cm.loudness_diff_lu ?? 0),
			);
		}
	}
	return {
		limits: limitsInForce(thresholds),
		goldens,
		noise_floor: worstNoise,
		controls,
	};
}
