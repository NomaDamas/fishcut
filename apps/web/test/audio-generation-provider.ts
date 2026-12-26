// Synthetic audio only, loaded by an isolated e2e daemon. No network/model generation.
import { statSync } from "node:fs";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	ApiProvider,
	CAPABILITIES,
	type DiscoveryContext,
	type DiscoveryResult,
	type ModelCatalog,
	type ProviderRegistry,
	type RunContext,
} from "@fishcut/core/providers";
import type {
	AudioRequest,
	AudioResult,
} from "../../../packages/core/providers/audio/types.ts";
import { catalogModel } from "../../../packages/core/providers/discovery-metadata.ts";

async function syntheticAudio(
	req: AudioRequest,
	ctx: RunContext,
): Promise<AudioResult> {
	ctx.progress?.(0.2, "오디오 생성 중");
	await Bun.sleep(450);
	ctx.signal?.throwIfAborted();
	const options = req.model.params.discovery_options as
		| Record<string, unknown>
		| undefined;
	const duration =
		typeof options?.duration_seconds === "number"
			? options.duration_seconds
			: 0.691;
	const result = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		`sine=f=440:d=${duration}`,
		"-ar",
		"48000",
		"-ac",
		"1",
		"-f",
		"wav",
		"-y",
		req.out,
	]);
	if (result.exitCode !== 0) throw new Error("fixture audio encoding failed");
	return { path: req.out, bytes: statSync(req.out).size };
}
class FixtureAudioProvider extends ApiProvider {
	readonly id = "ui-audio";
	readonly label = "테스트 오디오";
	readonly keyName = "FISHCUT_UI_AUDIO_KEY";
	readonly paid = true;
	readonly capabilities = [
		CAPABILITIES.musicGeneration,
		CAPABILITIES.soundEffectGeneration,
	];
	override async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		return {
			connection: "connected",
			tools: "available",
			source: "live",
			models: ctx.models.map((model) => ({
				...catalogModel(model),
				options: [
					{
						id: "duration_seconds",
						label: "길이 (초)",
						type: "number",
						min: model.capability === CAPABILITIES.musicGeneration ? 3 : 0.5,
						max: 30,
						executable: true,
					},
					model.capability === CAPABILITIES.musicGeneration
						? {
								id: "force_instrumental",
								label: "연주곡",
								type: "boolean",
								executable: true,
							}
						: {
								id: "loop",
								label: "반복 재생용",
								type: "boolean",
								executable: true,
							},
				],
			})),
		};
	}
	async generate(req: AudioRequest, ctx: RunContext): Promise<AudioResult> {
		if (!ctx.allowPaid)
			throw new Error("fixture expected explicit paid confirmation");
		return syntheticAudio(req, ctx);
	}
}
export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
) {
	registry.register(new FixtureAudioProvider());
	const stable = registry.get("stable-audio-3") as
		| (import("@fishcut/core/providers").Provider &
				import("../../../packages/core/providers/audio/types.ts").AudioGeneration)
		| undefined;
	if (stable)
		stable.generate = async (req, ctx) => {
			if (ctx.allowPaid)
				throw new Error("local fixture must not receive paid permission");
			return syntheticAudio(req, ctx);
		};
	for (const [id, capability, label] of [
		["ui-music", CAPABILITIES.musicGeneration, "테스트 음악 모델"],
		["ui-sfx", CAPABILITIES.soundEffectGeneration, "테스트 효과음 모델"],
	] as const)
		catalog.add({
			id,
			served_by: "ui-audio",
			capability,
			label,
			languages: [],
			default_for: [],
			params: {},
		});
}
