import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { decodeFile, RATE } from "./audio.ts";
import {
	audioIo,
	built,
	factsOf,
	measureBgm,
	measureSfx,
	measureText,
	type RenderCorr,
	renderDraft,
	renderedCorr,
} from "./checks.ts";
import type { BuiltRemake, RemakeSettings } from "./context.ts";
import { laggedCorrelation } from "./metrics.ts";
import { buildRemake } from "./remake.ts";
import { PROVISIONAL, readThresholds, type Thresholds } from "./thresholds.ts";

// `run.sh --calibrate`: measure before judging. (1) the noise floor: the same input built and measured twice. (2) broken
// controls: the built draft is copied and damaged with the same `capcut` edit commands a person would use, then run
// through the same measurement and verdict as a real draft. (3) valid-but-imperfect and wrong sound references for the
// BGM limit. The limits are derived from those numbers and written with the whole log.

export interface ControlResult {
	readonly name: string;
	readonly item: string;
	readonly measured: string;
	readonly fails: boolean;
}

/** What the rendered sound measured on one reference: two builds of the same input, and damaged drafts. */
export interface RenderMeasure {
	readonly floor: readonly RenderCorr[];
	readonly broken: readonly (RenderCorr & { name: string })[];
}

/** The `render` section of thresholds.json from an earlier run (other references keep their measurements). */
function previousRender(file: string): Record<string, RenderMeasure> {
	if (!existsSync(file)) return {};
	const parsed = JSON.parse(readFileSync(file, "utf8")) as {
		render?: Record<string, RenderMeasure>;
	};
	return parsed.render ?? {};
}

export interface Calibration {
	readonly thresholds: Thresholds;
	readonly floor: Record<string, unknown>;
	readonly controls: readonly ControlResult[];
	readonly bgm_references: Record<string, number>;
	readonly render: Record<string, RenderMeasure>;
	readonly log: readonly string[];
	readonly ok: boolean;
}

const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

export async function calibrate(
	s: RemakeSettings,
	refId: string,
): Promise<Calibration | { problem: string }> {
	const log: string[] = [];
	const first = await built(s, refId);
	if ("problem" in first) return first;
	const ref = s.refs.find((r) => r.id === refId);
	if (!ref) return { problem: `unknown reference ${refId}` };
	const second = s.build
		? await s.build(ref)
		: await buildRemake(s, ref, "twice");
	if ("problem" in second) return second;
	const p = PROVISIONAL;
	const bgmUnconfirmed = first.summary.bgm.some(
		(x) => x.status !== undefined && x.status !== "confirmed",
	);
	const seconds = Math.ceil(first.analysis.record.source.duration_us / 1e6);

	// 1. noise floor: two builds of the same input, each measured twice
	const a = await factsOf(s, first, first.draft);
	const b = await factsOf(s, second, second.draft);
	const bgmA = await measureBgm(s, first, a, p, "floor-a");
	const bgmB = await measureBgm(s, second, b, p, "floor-b");
	const sfxA = measureSfx(a, first, p);
	const sfxB = measureSfx(b, second, p);
	const textA = measureText(a, first, p);
	const textB = measureText(b, second, p);
	const floor = {
		bgm_corr: [bgmA.corr, bgmB.corr],
		bgm_lag_ms: [bgmA.lag_ms, bgmB.lag_ms],
		sfx_max_error_ms: [sfxA.max_error_ms, sfxB.max_error_ms],
		text_max_dstart_us: [textA.score.max_dstart_us, textB.score.max_dstart_us],
		text_max_dend_us: [textA.score.max_dend_us, textB.score.max_dend_us],
		text_max_position_err: [
			round(textA.score.max_position_err),
			round(textB.score.max_position_err),
		],
		text_max_colour_err: [
			round(textA.score.max_colour_err),
			round(textB.score.max_colour_err),
		],
	};
	log.push(`noise floor (same input built twice): ${JSON.stringify(floor)}`);

	// the rendered sound against the placement: each build is drawn and compared with its own placement
	const renderCorrOf = async (
		label: string,
		draft: string,
		plan: typeof a,
	): Promise<RenderCorr | { problem: string }> => {
		const out = await renderDraft(
			s,
			draft,
			join(first.dir, "work", `cal-render-${label}.mp4`),
		);
		if (!out.ok) return { problem: `calibrate render ${label}: ${out.why}` };
		return renderedCorr(s, first, out.path, plan, p, `-cal-${label}`);
	};
	const renderFloor: RenderCorr[] = [];
	for (const [label, build, facts] of [
		["a", first, a],
		["b", second, b],
	] as const) {
		const c = await renderCorrOf(label, build.draft, facts);
		if ("problem" in c) return c;
		renderFloor.push(c);
	}
	log.push(
		`render floor (same input built twice, each drawn and compared with its own placement): ${JSON.stringify(renderFloor)}`,
	);

	// 2. the BGM limit lies between wrong sound and a real but imperfect stem
	const io = audioIo(s);
	const bundle = first.analysis.bundle as string;
	const work = join(first.dir, "work");
	const ref0 = await decodeFile(
		io,
		join(bundle, "stems", "music.wav"),
		join(work, "cal-music.f32"),
		seconds,
	);
	const window = Math.round((p.bgm_search_ms / 1000) * RATE);
	const refs: Record<string, number> = {};
	for (const [name, file] of [
		["effects_stem", "effects.wav"],
		["vocals_stem", "vocals.wav"],
		["original_mix", "original.wav"],
	] as const) {
		if (!existsSync(join(bundle, "stems", file))) continue;
		const x = await decodeFile(
			io,
			join(bundle, "stems", file),
			join(work, `cal-${name}.f32`),
			seconds,
		);
		refs[name] = round(laggedCorrelation(ref0, x, window).corr);
	}
	log.push(
		`BGM reference points (correlation with the music stem, window ${p.bgm_search_ms} ms): ${JSON.stringify(refs)}`,
	);

	// 3. broken controls on copies of the built draft
	const controls: ControlResult[] = [];
	const renderBroken: (RenderCorr & { name: string })[] = [];
	const damage = async (
		name: string,
		edits: (facts: Awaited<ReturnType<typeof factsOf>>) => string[][],
	) => {
		const dir = join(first.dir, "controls", name);
		mkdirSync(dirname(dir), { recursive: true });
		const copy = join(
			dir,
			`fishcut-test-remake-${refId.toLowerCase()}-ctl-${name}`,
		);
		cpSync(first.draft, copy, { recursive: true });
		for (const args of edits(a)) {
			const r = await s.run(
				[
					join(s.root, "fishcut"),
					"capcut",
					args[0] as string,
					args[1] as string,
					copy,
					...args.slice(2),
					"--in-place",
					"--backup-dir",
					join(dir, "backups"),
					"--json",
				],
				{ cwd: s.root, env: s.env, timeoutMs: 180_000 },
			);
			if (r.code !== 0)
				throw new Error(
					`control ${name}: ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).slice(0, 200)}`,
				);
		}
		const ctl: BuiltRemake = { ...first, draft: copy, dir };
		return { copy, ctl, facts: await factsOf(s, ctl, copy) };
	};
	const sfxSeg = a.audio.find((x) => x.role === "sfx");
	if (sfxSeg) {
		const d = await damage("sfx-shift-200ms", () => [
			[
				"segment",
				"move",
				"--segment",
				sfxSeg.id,
				"--at",
				`${sfxSeg.at_us + 200_000}us`,
			],
		]);
		const m = measureSfx(d.facts, d.ctl, p);
		controls.push({
			name: "one SFX shifted by 200 ms",
			item: "AC-2 SFX",
			measured: `missing=${m.missing}/${m.events} extra=${m.extra}`,
			fails: !m.pass,
		});
	}
	const bgmSegs = a.audio.filter((x) => x.role === "bgm");
	if (bgmSegs.length > 0) {
		const d = await damage("bgm-offset-2s", () =>
			bgmSegs.map((x) => [
				"segment",
				"move",
				"--segment",
				x.id,
				"--at",
				`${x.at_us + 2_000_000}us`,
			]),
		);
		const m = await measureBgm(s, d.ctl, d.facts, p, "ctl-offset");
		controls.push({
			name: "BGM offset by 2 s",
			item: "AC-2 BGM",
			measured: `corr=${m.corr} lag_ms=${m.lag_ms}`,
			fails: !m.pass,
		});
		refs.bgm_offset_2s = m.corr;
		// the drawn sound of the damaged draft against the placement it should have had
		const c = await renderCorrOf("bgm-offset-2s", d.copy, a);
		if ("problem" in c) return c;
		renderBroken.push({ ...c, name: "BGM offset by 2 s" });
	}
	const text = a.texts[0];
	if (text) {
		const dropped = await damage("text-drop", () => [
			["segment", "delete", "--segment", text.id],
		]);
		const m1 = measureText(dropped.facts, first, p);
		controls.push({
			name: "one text 조각 dropped",
			item: "AC-3 text",
			measured: `matched=${m1.score.matched}/${m1.score.captions}`,
			fails: !m1.core,
		});
		const moved = await damage("text-move", () => [
			["segment", "transform", "--segment", text.id, "--x", "0.9"],
		]);
		const m2 = measureText(moved.facts, first, p);
		controls.push({
			name: "one text 조각 moved to the edge",
			item: "AC-3 text",
			measured: `position_ok=${m2.score.position_ok}/${m2.score.position_checked} max_pos_err=${round(m2.score.max_position_err)}`,
			fails: !m2.core,
		});
	}
	// 4. limits: between the worst wrong sound and the weakest valid one; text limits ten times the floor
	const wrong = Math.max(
		refs.effects_stem ?? 0,
		refs.vocals_stem ?? 0,
		refs.bgm_offset_2s ?? 0,
		0,
	);
	const valid = Math.min(
		...[Math.min(...floor.bgm_corr), refs.original_mix ?? 1],
	);
	const gap = valid > wrong;
	// a cover's music stem is not the song the draft plays: its floor sits under the wrong sounds, so the limit measured
	// on a reference whose song matches (the committed file) stays
	const bgmMin = gap
		? round((valid + wrong) / 2, 2)
		: (readThresholds(s.thresholdsFile)?.bgm_corr_min ?? p.bgm_corr_min);
	// render limits: between the weakest valid sound and the strongest damaged one over every reference measured so far
	const before = readThresholds(s.thresholdsFile);
	const render = {
		...previousRender(s.thresholdsFile),
		[refId]: { floor: renderFloor, broken: renderBroken },
	};
	const every = Object.values(render);
	const limitOf = (
		valid: number[],
		wrong: number[],
		kept: number,
		what: string,
	): number => {
		const v = Math.min(...valid);
		const w = Math.max(...wrong, Number.NEGATIVE_INFINITY);
		const ok = valid.length > 0 && wrong.length > 0 && v > w;
		// rounded down, so the weakest valid sound itself stays above the limit
		const limit = ok ? Math.floor(((v + w) / 2) * 100) / 100 : kept;
		log.push(
			`${what} limit: worst damaged ${wrong.length > 0 ? w : "none"}, weakest valid ${valid.length > 0 ? v : "none"} -> ${limit}${ok ? "" : " (no gap: earlier value kept)"}`,
		);
		return limit;
	};
	const renderMin = limitOf(
		every.flatMap((m) => m.floor.map((x) => x.corr)),
		every.flatMap((m) => m.broken.map((x) => x.corr)),
		before?.render_corr_min ?? p.render_corr_min,
		"render (whole sound)",
	);
	const bandMin = limitOf(
		every.flatMap((m) =>
			m.floor.flatMap((x) => (x.bgm_band === undefined ? [] : [x.bgm_band])),
		),
		every.flatMap((m) =>
			m.broken
				.filter((x) => x.name === "BGM offset by 2 s")
				.flatMap((x) => (x.bgm_band === undefined ? [] : [x.bgm_band])),
		),
		before?.render_bgm_band_min ?? p.render_bgm_band_min,
		"render (BGM band)",
	);
	// a rendered control fails when its correlation is under the limit (the BGM control: either one)
	for (const c of renderBroken)
		controls.push({
			name: `${c.name} (rendered)`,
			item: "AC-2 render",
			measured: `render_vs_plan_corr=${c.corr} bgm_band=${c.bgm_band ?? "n/a"}`,
			fails:
				c.corr < renderMin ||
				(c.name === "BGM offset by 2 s" &&
					c.bgm_band !== undefined &&
					c.bgm_band < bandMin),
		});
	for (const c of controls)
		log.push(
			`control "${c.name}" (${c.item}): ${c.measured} -> ${c.fails ? "FAIL (as it must)" : "PASS (control not caught)"}`,
		);

	log.push(
		`BGM limit: worst wrong ${wrong}, weakest valid ${valid} -> ${bgmMin}${gap ? "" : " (no gap: earlier value kept)"}`,
	);
	const thresholds: Thresholds = {
		...p,
		bgm_corr_min: bgmMin,
		render_corr_min: renderMin,
		render_bgm_band_min: bandMin,
		text_position: Math.max(
			0.02,
			round(10 * Math.max(...floor.text_max_position_err), 3),
		),
		text_colour: Math.max(
			6,
			round(10 * Math.max(...floor.text_max_colour_err), 1),
		),
	};
	const floorIdentical =
		JSON.stringify(floor.bgm_corr[0]) === JSON.stringify(floor.bgm_corr[1]) &&
		JSON.stringify(floor.sfx_max_error_ms[0]) ===
			JSON.stringify(floor.sfx_max_error_ms[1]) &&
		JSON.stringify(floor.text_max_position_err[0]) ===
			JSON.stringify(floor.text_max_position_err[1]);
	log.push(`floor identical across the two builds: ${floorIdentical}`);
	return {
		thresholds,
		floor: { ...floor, render_corr: renderFloor },
		controls,
		bgm_references: refs,
		render,
		log,
		ok:
			controls.length >= 4 &&
			controls.every((c) => c.fails) &&
			(gap || bgmUnconfirmed),
	};
}

export function writeThresholds(
	file: string,
	refId: string,
	c: Calibration,
	stub: boolean,
	when: string,
): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(
		file,
		`${JSON.stringify({ schema: 1, calibrated_at: when, reference: refId, remake: stub ? "stub" : "command", thresholds: c.thresholds, floor: c.floor, bgm_reference_points: c.bgm_references, render: c.render, controls: c.controls, log: c.log }, null, 2)}\n`,
	);
}
