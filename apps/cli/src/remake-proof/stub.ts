import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { groupCaptions, REMAKE_RULES } from "@fishcut/core/remake";
import type { Runner } from "../capcut-proof/types.ts";
import { REMAKE_CANVAS } from "../remake.ts";
import type { AnalysisRecord } from "./analysis.ts";
import type { RemakeSummary } from "./context.ts";

// REMAKE_STUB=1: the harness builds a minimal draft from the analysis record with the `capcut` edit commands (the
// same path a person or agent has), so the metrics can be exercised before the remake command (row 6) exists. It is a
// stand-in, never a remake: every cut is the reference's own picture (method `stub`, a placeholder clip), the BGM is the
// reference's own 배경음 stem, each sound is a generated sine tone. AC-4 therefore FAILs on a stub draft by design.
// The edit commands cannot write a text 조각 animation (the writer refuses it), so a stub draft has no in-animation and
// AC-3 reports that count.

export interface StubInput {
	readonly root: string;
	readonly dir: string;
	readonly name: string;
	readonly reference: string;
	readonly media: string;
	readonly record: AnalysisRecord;
	/** The reference's 배경음 stem (rea-video stems/music.wav). */
	readonly bgmStem: string;
	readonly run: Runner;
	readonly env: Readonly<Record<string, string>>;
}

const SYNTHETIC_EMPTY = "packages/core/capcut/fixtures/synthetic-empty";
const FREQ: Record<string, number> = {
	pop: 880,
	ding: 1320,
	whoosh: 300,
	click: 2000,
	impact: 120,
	typing: 1000,
	hit: 200,
};

export async function buildStub(
	input: StubInput,
): Promise<{ draft: string; summary: RemakeSummary }> {
	const { root, dir, run, env, record } = input;
	const draft = join(dir, input.name);
	const backups = join(dir, "backups");
	mkdirSync(backups, { recursive: true });
	mkdirSync(join(dir, "stub-media"), { recursive: true });
	cpSync(join(root, SYNTHETIC_EMPTY), draft, { recursive: true });
	const fc = join(root, "fishcut");
	const edit = async (args: string[]) => {
		const r = await run(
			[
				fc,
				"capcut",
				...insertDraft(args, draft),
				"--in-place",
				"--backup-dir",
				backups,
				"--json",
			],
			{ cwd: root, env, timeoutMs: 180_000 },
		);
		if (r.code !== 0)
			throw new Error(
				`capcut ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).slice(0, 300)}`,
			);
		return JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as {
			changes?: { node: string; change: string; id: string }[];
		};
	};
	const idOf = (res: Awaited<ReturnType<typeof edit>>, node: string) =>
		res.changes?.find((c) => c.node === node && c.change === "add")?.id;

	const w = record.source.width ?? 576;
	const h = record.source.height ?? 1024;
	await edit([
		"canvas",
		"set",
		"--size",
		`${w}x${h}`,
		"--fps",
		String(Math.round(record.source.fps ?? 30)),
	]);

	// pictures: one 조각 per cut, the reference's own frames (a placeholder), on one track
	const cuts: RemakeSummary["cuts"][number][] = [];
	let videoTrack: string | undefined;
	for (const [i, shot] of record.shots.entries()) {
		const res = await edit([
			"asset",
			"add",
			"--video",
			input.media,
			"--at",
			`${shot.start_us}us`,
			"--range",
			`${shot.start_us}us-${shot.end_us}us`,
			...(videoTrack ? ["--track", videoTrack] : ["--track", "new"]),
		]);
		videoTrack ??= idOf(res, "track");
		cuts.push({
			index: i + 1,
			start_us: shot.start_us,
			end_us: shot.end_us,
			method: "stub",
		});
	}

	// BGM: the reference's own music stem over each stretch where music plays
	const bgm: RemakeSummary["bgm"][number][] = [];
	let bgmTrack: string | undefined;
	for (const seg of record.music?.segments ?? []) {
		const res = await edit([
			"music",
			"add",
			"--file",
			input.bgmStem,
			"--at",
			`${seg.start_us}us`,
			"--range",
			`${seg.start_us}us-${seg.end_us}us`,
			...(bgmTrack ? ["--track", bgmTrack] : ["--track", "new"]),
		]);
		bgmTrack ??= idOf(res, "track");
		bgm.push({
			file: input.bgmStem,
			at_us: seg.start_us,
			source: "reference-music-stem (stub)",
			license: "n/a (stub)",
			score: 1,
		});
	}

	// sounds: a generated tone per analysed event, on tracks reused when they do not overlap
	const sfx: RemakeSummary["sfx"][number][] = [];
	const sfxTracks: { id: string; end: number }[] = [];
	for (const [i, ev] of record.sfx.entries()) {
		const file = join(
			dir,
			"stub-media",
			`sfx-${String(i + 1).padStart(4, "0")}-${ev.type}.wav`,
		);
		const seconds = Math.min(0.3, Math.max(0.05, ev.duration_us / 1e6));
		const gen = await run(
			[
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"lavfi",
				"-i",
				`sine=frequency=${FREQ[ev.type] ?? 600}:duration=${seconds}`,
				"-ar",
				"44100",
				file,
			],
			{ cwd: root, env, timeoutMs: 60_000 },
		);
		if (gen.code !== 0)
			throw new Error(`ffmpeg sine failed: ${gen.stderr.slice(0, 200)}`);
		const free = sfxTracks.find((t) => t.end <= ev.at_us);
		const res = await edit([
			"sfx",
			"add",
			"--file",
			file,
			"--at",
			`${ev.at_us}us`,
			"--duration",
			`${Math.round(seconds * 1e6)}us`,
			"--track",
			free ? free.id : "new",
		]);
		const end = ev.at_us + Math.round(seconds * 1e6);
		if (free) free.end = end;
		else {
			const id = idOf(res, "track");
			if (id) sfxTracks.push({ id, end });
		}
		sfx.push({
			file: `sfx-${String(i + 1).padStart(4, "0")}-${ev.type}.wav`,
			at_us: ev.at_us,
			type: ev.type,
			source: "stub-sine",
			license: "synthetic (generated by the harness)",
			score: null,
		});
	}

	// text: one 조각 per text the reference shows (the remake's own grouping of the OCR readings, #1488), colour,
	// outline and position from the record; dropped readings go to `skipped` with the reason
	const textTracks: { id: string; end: number }[] = [];
	const grouped = groupCaptions(
		record.captions,
		REMAKE_RULES.text,
		REMAKE_CANVAS,
	);
	const texts: { caption_id: string; caption_ids: readonly string[] }[] = [];
	for (const c of grouped.groups) {
		texts.push({ caption_id: c.id, caption_ids: c.members });
		const centre = c.bbox
			? { x: c.bbox.x + c.bbox.w / 2, y: c.bbox.y + c.bbox.h / 2 }
			: undefined;
		const free = textTracks.find((t) => t.end <= c.start_us);
		const args = [
			"text",
			"add",
			`--text=${c.text.split("/").join("\n")}`,
			"--at",
			`${c.start_us}us`,
			"--duration",
			`${c.end_us - c.start_us}us`,
			"--track",
			free ? free.id : "new",
		];
		if (c.style.fill) args.push("--color", c.style.fill);
		if (centre)
			args.push(
				`--x=${(centre.x * 2 - 1).toFixed(4)}`,
				`--y=${(-(centre.y * 2 - 1)).toFixed(4)}`,
			);
		const res = await edit(args);
		if (free) free.end = c.end_us;
		else {
			const id = idOf(res, "track");
			if (id) textTracks.push({ id, end: c.end_us });
		}
		const seg = idOf(res, "segment");
		if (c.style.stroke && seg)
			await edit([
				"text",
				"style",
				"--segment",
				seg,
				"--outline-color",
				c.style.stroke,
				"--outline-width",
				String(Math.max(0.05, c.style.stroke_ratio ?? 0.1)),
			]);
	}

	const summary: RemakeSummary = {
		schema: "fishcut.remake-summary",
		remake: "stub",
		reference: input.reference,
		bgm,
		sfx,
		cuts,
		texts,
		skipped: grouped.dropped.map((d) => ({
			what: "text",
			id: d.id,
			reason: d.reason,
		})),
	};
	writeFileSync(
		join(dir, "remake-summary.json"),
		`${JSON.stringify(summary, null, 2)}\n`,
	);
	if (!existsSync(draft)) throw new Error("stub draft was not written");
	return { draft, summary };
}

/** `capcut <group> <verb> <draft> <flags>`: the draft goes right after the two command words. */
export function insertDraft(args: readonly string[], draft: string): string[] {
	return [args[0] as string, args[1] as string, draft, ...args.slice(2)];
}
