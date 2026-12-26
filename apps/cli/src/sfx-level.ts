// 효과음 음량 정하기 (#2362): the lines `./fishcut sfx-level` prints for a finished `audio.sfx_level` job. The numbers are
// the job's result (apps/server/src/sfx-level-job.ts); this only reads them.

interface Level {
	segment_id?: unknown;
	name?: unknown;
	at_us?: unknown;
	momentary_max_lufs?: unknown;
	peak_dbfs?: unknown;
	gain_db?: unknown;
	change_db?: unknown;
	clamped_by_ceiling?: unknown;
	capped_by_max_volume?: unknown;
	volume?: unknown;
	current_volume?: unknown;
}

const num = (v: unknown, digits: number, sign = false): string =>
	typeof v === "number" && Number.isFinite(v)
		? `${sign && v >= 0 ? "+" : ""}${v.toFixed(digits)}`
		: "?";

/** The report: the voice level and the two rules, a line per sound effect, what was skipped, and what was written. */
export function sfxLevelLines(result: unknown): string[] {
	if (typeof result !== "object" || result === null) return [];
	const r = result as {
		voice_reference_lufs?: unknown;
		below_voice_db?: unknown;
		peak_ceiling_dbfs?: unknown;
		base_revision?: unknown;
		levels?: unknown;
		skipped?: unknown;
		applied?: { changed?: unknown; entry?: unknown };
	};
	const out: string[] = [
		`voice ${num(r.voice_reference_lufs, 1)} LUFS; sound effects: loudest 400 ms ${num(r.below_voice_db, 1)} dB under it, sample peak at most ${num(r.peak_ceiling_dbfs, 1)} dBFS`,
	];
	const levels = Array.isArray(r.levels) ? (r.levels as Level[]) : [];
	for (const l of levels) {
		const notes = [
			l.clamped_by_ceiling === true ? "held by the peak ceiling" : "",
			l.capped_by_max_volume === true ? "held by the largest volume" : "",
		].filter(Boolean);
		out.push(
			`${String(l.segment_id)}${typeof l.name === "string" ? ` ${l.name}` : ""}${typeof l.at_us === "number" ? ` at ${(l.at_us / 1e6).toFixed(2)}s` : ""}: volume ${num(l.current_volume, 4)} -> ${num(l.volume, 4)} (${num(l.change_db, 1, true)} dB), loudest 400 ms ${num(l.momentary_max_lufs, 1)} LUFS and peak ${num(l.peak_dbfs, 1)} dBFS at volume 1${notes.length ? `, ${notes.join(", ")}` : ""}`,
		);
	}
	for (const s of Array.isArray(r.skipped)
		? (r.skipped as { segment_id?: unknown; reason?: unknown }[])
		: [])
		out.push(
			`skipped ${String(s.segment_id)}: ${s.reason === "volume_keyframes" ? "it has volume keyframes, so its volume is not read" : "no sound to measure"}`,
		);
	if (r.applied)
		out.push(
			r.applied.changed === 0
				? "nothing to write: every volume is already where the rule puts it"
				: `wrote ${String(r.applied.changed)} volumes in one history entry (${String(r.applied.entry)}); undo takes them back`,
		);
	else
		out.push(
			`nothing was written. To write these volumes: sfx-level --apply${typeof r.base_revision === "string" ? ` --base-revision ${r.base_revision}` : ""}`,
		);
	return out;
}
