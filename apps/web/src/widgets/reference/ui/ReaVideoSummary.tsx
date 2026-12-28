// The rea-video result of the last 분석 of a reference (#1220): names and states only (#1156). Every value is what
// the daemon returned in `analysis` (packages/core/providers/reference/rea-video.ts and the worker's 곡 인식 and
// 폰트 식별); a value the provider did not give shows as 미확인, nothing is filled in.

/** The part of `reference.analyze`'s `analysis` this summary reads. */
export interface ReaVideoAnalysis {
	summary?: {
		/** rea-video's sentence (mix percentages, overlays, real footage, ...); the tooltip of 제작 방식. */
		verdict?: string;
		/** Production labels by share of the duration, largest first; the first is the 제작 방식 shown. */
		production_mix?: { label?: string; ratio?: number }[];
		confidence?: number;
		duration?: number;
		shots?: number;
	} | null;
	audio?: { music?: { tempo_bpm?: number } | null } | null;
	remake?: { units?: unknown[] } | null;
	language?: { report?: string; report_supported?: boolean };
	transcript?: { status?: string; lines?: number; reason?: string };
	full_analysis?: { status?: string; vlm?: { status?: string } };
	music_recognition?: {
		status?: string;
		reason?: string;
		matches?: { matched?: boolean; title?: string; artist?: string }[];
	};
	font_candidates?: {
		status?: string;
		reason?: string;
		sent?: { frame?: string; service?: string };
		candidates?: { name?: string; license?: string }[];
	};
}

const STATE: { readonly [status: string]: string } = {
	complete: "완료",
	partial: "일부",
	disabled: "끔",
	not_requested: "안 함",
	needs_full_analysis: "전체 분석 필요",
	paid_not_allowed: "유료 확인 없음",
	unavailable: "안 됨",
	no_match: "일치 없음",
	no_text_frame: "글자 프레임 없음",
	ok: "완료",
	failed: "실패",
	not_configured: "설정 없음",
	off: "끔",
};
const state = (s: string | undefined) =>
	s === undefined ? "미확인" : (STATE[s] ?? s);

export function ReaVideoSummary({ analysis }: { analysis: ReaVideoAnalysis }) {
	const s = analysis.summary ?? undefined;
	const bpm = analysis.audio?.music?.tempo_bpm;
	const songs = (analysis.music_recognition?.matches ?? []).filter(
		(m) => m.matched,
	);
	const fonts = analysis.font_candidates;
	const mix = s?.production_mix?.[0];
	return (
		<section
			className="reference-rea-summary"
			data-testid="reference-rea-summary"
		>
			<strong>rea-video 분석</strong>
			<small data-testid="reference-rea-verdict" title={s?.verdict}>
				제작 방식 {mix?.label ?? "미확인"}
				{typeof mix?.ratio === "number" && mix.ratio < 1
					? ` ${Math.round(mix.ratio * 100)}%`
					: ""}{" "}
				· 신뢰도{" "}
				{typeof s?.confidence === "number" ? s.confidence.toFixed(2) : "미확인"}
			</small>
			<small>
				컷 {s?.shots ?? "미확인"}개 · 길이 {s?.duration ?? "미확인"}초 · 재현
				단위 {analysis.remake?.units?.length ?? "미확인"}개
				{typeof bpm === "number" ? ` · ${Math.round(bpm)} BPM` : ""}
			</small>
			{analysis.language?.report_supported === false ? (
				<small data-testid="reference-rea-language">
					보고서 언어 {analysis.language.report ?? "en"} (한국어 없음)
				</small>
			) : null}
			<small data-testid="reference-rea-transcript">
				전사 {state(analysis.transcript?.status)}
				{typeof analysis.transcript?.lines === "number"
					? ` ${analysis.transcript.lines}줄`
					: ""}
				{" · "}전체 분석 {state(analysis.full_analysis?.status)} · VLM{" "}
				{state(analysis.full_analysis?.vlm?.status)}
			</small>
			{analysis.music_recognition ? (
				<small
					data-testid="reference-rea-music"
					title={analysis.music_recognition.reason}
				>
					곡 인식 {state(analysis.music_recognition.status)}
					{songs.length > 0
						? ` · ${songs.map((m) => `${m.title ?? "?"} - ${m.artist ?? "?"}`).join(", ")}`
						: ""}
				</small>
			) : null}
			{fonts ? (
				<small
					data-testid="reference-rea-fonts"
					title={
						fonts.sent
							? `${fonts.sent.frame} -> ${fonts.sent.service}`
							: fonts.reason
					}
				>
					폰트 식별 {state(fonts.status)}
					{fonts.candidates && fonts.candidates.length > 0
						? ` · ${fonts.candidates.map((c) => c.name).join(", ")}`
						: ""}
					{fonts.sent?.frame ? ` · 보낸 프레임 ${fonts.sent.frame}` : ""}
				</small>
			) : null}
		</section>
	);
}
