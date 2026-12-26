import type { Json } from "@fishcut/core/kernel";
import type {
	DiscoveredModel,
	ProviderDiscovery,
} from "@fishcut/core/providers";
import {
	estimateCall,
	type GenerationCall,
} from "@fishcut/core/providers/cost";

export type GenerationKind = "audio" | "image" | "video" | "music" | "sfx";
export const GENERATION = {
	audio: {
		capability: "text_to_speech",
		job: "speech.generate",
		label: "AI 음성",
		assetKind: "audio",
		defaultName: "생성한 음성",
		promptLabel: "읽을 글",
	},
	image: {
		capability: "image_generation",
		job: "image.generate",
		label: "AI 이미지",
		assetKind: "image",
		defaultName: "생성한 이미지",
		promptLabel: "프롬프트",
	},
	video: {
		capability: "video_generation",
		job: "video.generate",
		label: "AI 영상",
		assetKind: "video",
		defaultName: "생성한 영상",
		promptLabel: "프롬프트",
	},
	music: {
		capability: "music_generation",
		job: "music.generate",
		label: "AI 음악",
		assetKind: "audio",
		defaultName: "생성한 음악",
		promptLabel: "음악 설명",
	},
	sfx: {
		capability: "sound_effect_generation",
		job: "sound_effect.generate",
		label: "AI 효과음",
		assetKind: "audio",
		defaultName: "생성한 효과음",
		promptLabel: "효과음 설명",
	},
} as const;

/** Discovery is evidence of installation; catalog/configured alone is not. */
export function unavailable(
	provider: ProviderDiscovery,
	model: DiscoveredModel,
	configured = false,
): string | null {
	if (!model.supported) return model.reason ?? "지원 안 함";
	if (
		provider.runs === "api" &&
		provider.connection !== "connected" &&
		!(
			provider.connection === "unsupported" &&
			configured &&
			model.source === "catalog"
		)
	)
		return (
			(
				{
					key_missing: "API 키 없음",
					rejected: "연결 거부",
					unreachable: "연결 실패",
					unchecked: "연결 확인 필요",
					unsupported: "지원 안 함",
				} as Record<string, string>
			)[provider.connection] ?? "연결 확인 필요"
		);
	if (provider.runs === "local" && provider.tools === "missing")
		return "실행 도구 없음";
	if (provider.runs === "local" && model.availability === "missing")
		return model.reason ?? "모델 설치 필요";
	if (provider.runs === "local" && model.availability !== "installed")
		return model.reason ?? "모델 설치 확인 필요";
	return null;
}

/**
 * The 예상 금액 (단어장) line next to the paid confirmation: what one call of this model asks for, from the price the
 * daemon sent with the model and what the panel will send (the trimmed text in its language, one image, the video's
 * seconds by the picked option or the model's default, one request for music and sound effects). The quantities come
 * from core `callCounts`, the function the daemon's job counts with, so this is the job's `estimate`. "모름" when the
 * catalog has no price or an old one; never a guess (#1888).
 */
export function estimatedCostText(
	kind: GenerationKind,
	model: Pick<DiscoveredModel, "price" | "price_defaults">,
	text: string,
	language: string,
	options: Record<string, Json>,
	now: Date = new Date(),
): string {
	const optionOf = (name: string): string | undefined => {
		const value = options[name] ?? model.price_defaults?.[name];
		return value === undefined ? undefined : String(value);
	};
	const call: GenerationCall =
		kind === "audio"
			? { kind: "speech", text: text.trim(), language }
			: kind === "image"
				? { kind: "image" }
				: kind === "video"
					? { kind: "video", optionOf }
					: { kind: "audio" };
	const e = estimateCall(model.price, call, optionOf, now);
	return "usd" in e ? `예상 금액 ${usdText(e.usd)}` : "예상 금액 모름";
}

/** The panel shows 4 decimals. A paid call under this would read 약 $0, so it reads "미만" instead (#1925). */
const USD_FLOOR = 0.0001;

/**
 * The dollar part of the 예상 금액 line: 4 decimals, "$0.0001 미만" above 0 and under the floor (no "약": an amount
 * that is "under" something is not also "about" it), and 0 (free) stays "약 $0". The daemon's sentence and the CLI keep
 * 6 decimals (`usdText` in `apps/server/src/paid-cost.ts`), so the same estimate reads longer there.
 */
function usdText(usd: number): string {
	if (usd > 0 && usd < USD_FLOOR) return `$${USD_FLOOR} 미만`;
	return `약 $${Number(usd.toFixed(4))}`;
}

/** Only fields the selected adapter consumes are sent. Never carry another model's options. */
export function executableOptions(
	model: DiscoveredModel,
	values: Record<string, Json>,
): Record<string, Json> {
	return Object.fromEntries(
		model.options
			.filter(
				(o) =>
					o.executable &&
					o.id !== "voice" &&
					values[o.id] !== undefined &&
					!(o.type === "enum" && values[o.id] === ""),
			)
			.map((o) => [o.id, values[o.id] as Json]),
	);
}

/** The `image.generate` params a 그림체 pick adds: nothing for 자동 (null), `image_style` for a preset (#1616). */
export function imageStyleParams(styleId: string | null): Record<string, Json> {
	return styleId ? { image_style: styleId } : {};
}

/**
 * An agent CLI the daemon runs for `image.generate` (providers `codex` #1616 and `grok` #1929): the person's own
 * login draws one image. One entry per agent; the panel (ui/AgentImagePanel.tsx) and the 이미지 mode buttons are made
 * from this table, so a new agent is one entry here, one model in packages/core/providers/models.json and one provider.
 */
export interface AgentImage {
	/** Part of the test ids: `generation-image-<key>-...`. */
	readonly key: string;
	/** The provider id (`GET /api/providers/<id>`) and the catalog model the job names. */
	readonly provider: string;
	readonly model: string;
	/** The screen name: the mode button, the heading and the default 보관함 이름. */
	readonly label: string;
	/** The one line under the heading: who draws and whose usage it counts against. */
	readonly usage: string;
	/** Why the panel cannot start when the daemon gave no reason (the CLI is not on PATH). */
	readonly missing: string;
	readonly start: string;
	readonly busy: string;
	/** Whether the 투명 배경 요청 checkbox is shown (the agent's file can carry transparency). */
	readonly transparent: boolean;
}

export const AGENT_IMAGES = {
	codex: {
		key: "codex",
		provider: "codex",
		model: "codex-image",
		label: "Codex 이미지",
		usage:
			"이 컴퓨터의 Codex CLI가 만듭니다. 생성량은 내 Codex 사용량에 포함됩니다.",
		missing: "Codex CLI(codex)를 찾을 수 없습니다",
		start: "Codex로 생성",
		busy: "Codex 이미지 생성 중 (몇 분 걸릴 수 있습니다)",
		transparent: true,
	},
	grok: {
		key: "grok",
		provider: "grok",
		model: "grok-image",
		label: "Grok 이미지",
		usage:
			"이 컴퓨터의 Grok CLI가 만듭니다. 생성량은 내 Grok 사용량에 포함됩니다. 그림 설명은 xAI로 보내집니다.",
		missing: "Grok CLI(grok)를 찾을 수 없습니다",
		start: "Grok으로 생성",
		busy: "Grok 이미지 생성 중",
		// Grok draws a JPEG: it has no transparency to ask for
		transparent: false,
	},
} as const satisfies Record<string, AgentImage>;
export type AgentImageKey = keyof typeof AGENT_IMAGES;
export const AGENT_IMAGE_KEYS = Object.keys(AGENT_IMAGES) as AgentImageKey[];

/**
 * The scene an agent panel sends as `image.generate`'s prompt: the person's words and the canvas and background lines.
 * A picked 그림체 is not composed here: the job wraps this scene in the preset's fragment (`image_style`).
 */
export function agentImageScene(input: {
	scene: string;
	aspect: string;
	transparent: boolean;
}): string {
	const layout = `Compose the image for a ${input.aspect} canvas.`;
	const background = input.transparent
		? "Use a transparent background where it suits the subject."
		: "Use an opaque background.";
	return `${input.scene.trim()}\n\n${layout} ${background}`;
}
