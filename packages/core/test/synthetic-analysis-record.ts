// A made-up 분석 기록 for the 레퍼런스 템플릿 tests (#2540): no video is behind it. The texts are nonsense sentences,
// so a test that looks for them in an output cannot match the output's own words by chance.
import type {
	AnalysisRecord,
	CaptionStyle,
	RecordCaption,
	RecordShot,
} from "../providers/reference/analysis-record.ts";

export const SPOKEN = [
	"보라색 코끼리가 냉장고 속에서 낮잠을 잤다",
	"그러자 펭귄 세 마리가 우산을 빌리러 왔다",
	"purple elephants quietly borrow seven broken umbrellas",
];

export const ON_SCREEN = [
	"수요일마다 고래가 빵집을 턴다",
	"감자튀김 왕국의 비밀 회의록",
	"never trust a sleepy lighthouse keeper",
	"연필이 지우개에게 편지를 썼다",
	"달팽이 택배는 내년에 도착함",
	"양말 한 짝의 장대한 모험담",
];

export const PLAIN_STYLE: CaptionStyle = {
	fill: "#ffe600",
	fill_name: "yellow",
	stroke: "#000000",
	stroke_name: "black",
	stroke_ratio: 0.05,
	box: null,
	weight: 0.1,
	highlight_name: null,
	multicolor: false,
};

/** One subtitle of one line: `centre` and `height` are shares of the picture height. */
export function caption(
	i: number,
	text: string,
	over: Partial<RecordCaption> = {},
	centre = 0.7,
	height = 0.045,
): RecordCaption {
	const start = 500_000 + i * 4_000_000;
	return {
		id: `cap_${String(i).padStart(3, "0")}`,
		start_us: start,
		end_us: start + 2_000_000,
		text,
		lines: text.split("/"),
		kind: "subtitle",
		bbox: { x: 0.2, y: centre - height / 2, w: 0.6, h: height },
		angle: 0,
		band: "bottom",
		line_height: height,
		style: PLAIN_STYLE,
		anim_in: { kind: "pop", raw: "pop" },
		anim_out: null,
		confidence: 0.99,
		shot: null,
		source: "packaging",
		...over,
	};
}

export function shot(
	i: number,
	start_s: number,
	end_s: number,
	over: Partial<RecordShot["production"]> = {},
): RecordShot {
	return {
		id: `shot_${String(i + 1).padStart(3, "0")}`,
		index: i + 1,
		start_us: start_s * 1e6,
		end_us: end_s * 1e6,
		framing: {
			shot_size: "close-up",
			camera_angle: "eye level",
			subject: "face",
			position: "centred",
			center: { x: 0.5, y: 0.4 },
			face: { height: 0.3, area: 0.1 },
		},
		camera: {
			support: "fixed",
			motion: "static",
			move: null,
			shake: 0,
			zoom_per_s: 0,
			pan_px_per_s: 0,
			pan_dir_deg: 0,
			rot_deg_per_s: 0,
		},
		production: {
			kind: "live_action",
			confidence: 0.91,
			origin: "real",
			decided_by: "fused_agent",
			role: "hook",
			...over,
		},
	};
}

/** A 30 s vertical reference: six cuts, six subtitles low in the picture, speech, music and three sound effects. */
export function syntheticRecord(
	over: Partial<AnalysisRecord> = {},
): AnalysisRecord {
	return {
		schema: "fishcut.analysis-record",
		provider: "rea-video",
		provider_version: "0.0.0-synthetic",
		source: { duration_us: 30_000_000, width: 1080, height: 1920, fps: 30 },
		shots: [
			shot(0, 0, 2),
			shot(1, 2, 6, { kind: "screen_capture" }),
			shot(2, 6, 12, { kind: "cg_3d" }),
			shot(3, 12, 18),
			shot(4, 18, 24),
			shot(5, 24, 30, { kind: "anim_2d" }),
		],
		captions: ON_SCREEN.map((text, i) => caption(i, text)),
		sfx: [1_000_000, 9_000_000, 17_000_000].map((at_us) => ({
			at_us,
			duration_us: 300_000,
			type: "pop",
			level_db: -18,
			strength: 2,
			confidence: "medium",
			source: "effects_stem",
			anchor: `text label "${ON_SCREEN[0]}" appears`,
			anchor_type: "label_in",
			anchor_offset_us: 0,
			sound: { centroid_hz: 2000, hf_ratio: 0.3, bed_db: -30 },
		})),
		music: {
			segments: [{ start_us: 0, end_us: 30_000_000 }],
			tempo_bpm: 120,
			tempo_alternatives: [],
			beats_us: [500_000, 1_000_000],
			beat_strength: 1,
			key: null,
			section_changes_us: [],
			energy_curve_db: [-20, -18],
			energy_step_us: 500_000,
			recognition: null,
			source_guess: null,
		},
		speech: SPOKEN.map((text, i) => ({
			start_us: i * 3_000_000,
			end_us: i * 3_000_000 + 2_500_000,
			text,
			emotion: null,
			lang: "ko",
			timing: "measured",
		})),
		analyzed: { speech: true, sound: true },
		...over,
	};
}

export const JUDGEMENT = {
	label: "질문 뒤 반전",
	summary: "질문으로 열고 근거를 쌓은 뒤 마지막에 뒤집는 설명",
	card_summary: "질문 던지고 뒤집기",
	structure: [
		{
			role: "topic",
			devices: ["hook"],
			label: "질문 던지기",
			rule: "첫 문장에서 시청자가 답을 모를 질문을 던진다",
		},
		{
			role: "development",
			label: "근거 쌓기",
			rule: "확인한 사실을 하나씩 화면과 함께 보인다",
		},
		{
			role: "outcome",
			devices: ["twist"],
			label: "뒤집기",
			rule: "처음 예상과 다른 답을 보이고 끝낸다",
		},
	],
	tone: ["짧은 구어체로 말한다", "한 문장에 하나만 말한다"],
	assets: [{ use: "근거 문장", prefer: "직접 만든 화면 녹화" }],
};

export const SOURCE = {
	sha256: "a".repeat(64),
	url: "https://www.youtube.com/watch?v=synthetic01",
	title: "합성 시험용 제목",
	channel: "합성 채널",
};

/** The `breakdown.json` of a made-up 분석 묶음 of the same video: six reviewed cuts of 5 s, all of it read. */
export const BREAKDOWN = {
	schema: "rea_video.breakdown.v1",
	tool: { version: "synthetic" },
	source: { duration: 30, width: 1080, height: 1920, fps: 30 },
	shots: [0, 1, 2, 3, 4, 5].map((i) => ({
		id: `shot_00${i + 1}`,
		index: i + 1,
		start: i * 5,
		end: (i + 1) * 5,
		base: { label: "live_action", confidence: 0.9, decided_by: "user" },
	})),
	packaging: {
		text_cues: ON_SCREEN.map((text, i) => ({
			id: `cue_${i}`,
			t0: 0.5 + i * 4,
			t1: 2.5 + i * 4,
			text,
			kind: "subtitle",
			bbox: [0.2, 0.6775, 0.6, 0.045],
			line_h: 0.045,
			conf: 0.99,
			style: { fill: "#ffe600", stroke: "#000000", stroke_ratio: 0.05 },
		})),
	},
	audio: {
		music: { present: true, segments: [[0, 30]] },
		sfx: { events: [{ t: 1, type: "pop" }] },
	},
	speech: {
		ok: true,
		lines: SPOKEN.map((text, i) => ({
			start: i * 3,
			end: i * 3 + 2.5,
			text,
			lang: "ko",
		})),
	},
};
