import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { ModelCatalog } from "@fishcut/core/providers";
import {
	ApiProvider,
	CAPABILITIES,
	type ImageRequest,
	Provider,
	type ProviderRegistry,
	type RunContext,
} from "@fishcut/core/providers";
import { registerProviders as speech } from "../../../../packages/core/providers/test/fake-speech.ts";

class FixtureVisual extends Provider {
	readonly id = "fixture-visual";
	readonly label = "Generated media fixture";
	readonly runs = "local" as const;
	readonly capabilities = [
		CAPABILITIES.imageGeneration,
		CAPABILITIES.videoGeneration,
		CAPABILITIES.musicGeneration,
		CAPABILITIES.soundEffectGeneration,
	];
	async generate(req: ImageRequest, ctx: RunContext) {
		if (req.prompt === "fail") throw new Error("fixture failure");
		if (req.prompt === "invalid") {
			await Bun.write(req.out, "not media");
			return { path: req.out, bytes: 9 };
		}
		if (
			[
				CAPABILITIES.musicGeneration,
				CAPABILITIES.soundEffectGeneration,
			].includes(
				req.model.capability as "music_generation" | "sound_effect_generation",
			)
		) {
			const p = Bun.spawn(
				[
					FFMPEG,
					"-v",
					"error",
					"-y",
					"-f",
					"lavfi",
					"-i",
					"sine=frequency=440:duration=0.7",
					"-ar",
					String(req.model.params.sample_rate ?? 44_100),
					"-f",
					req.prompt === "flac" ? "flac" : "wav",
					req.out,
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			const abort = () => p.kill();
			ctx.signal?.addEventListener("abort", abort, { once: true });
			try {
				if ((await p.exited) !== 0)
					throw new Error(await new Response(p.stderr).text());
			} finally {
				ctx.signal?.removeEventListener("abort", abort);
			}
			return {
				path: req.out,
				bytes: Bun.file(req.out).size,
				...(req.model.capability === CAPABILITIES.musicGeneration
					? { generation_params: { frequency: 440 } }
					: {}),
			};
		}
		const video = req.model.capability === CAPABILITIES.videoGeneration;
		const proc = Bun.spawn(
			[
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"lavfi",
				"-i",
				"color=c=blue:s=64x96:r=10:d=1",
				...(video
					? ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4"]
					: ["-frames:v", "1", "-c:v", "png", "-f", "image2"]),
				req.out,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		const abort = () => proc.kill();
		ctx.signal?.addEventListener("abort", abort, { once: true });
		try {
			if ((await proc.exited) !== 0)
				throw new Error(await new Response(proc.stderr).text());
		} finally {
			ctx.signal?.removeEventListener("abort", abort);
		}
		return { path: req.out, bytes: Bun.file(req.out).size };
	}
}
class PaidFixture extends ApiProvider {
	readonly id = "fixture-paid";
	readonly label = "Paid fixture";
	readonly keyName = "FIXTURE_KEY";
	readonly paid = true;
	readonly capabilities = [
		CAPABILITIES.textToSpeech,
		CAPABILITIES.imageGeneration,
		CAPABILITIES.videoGeneration,
		CAPABILITIES.musicGeneration,
		CAPABILITIES.soundEffectGeneration,
	];
	constructor() {
		super({ keys: () => "fake-test-key" });
	}
}
export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
) {
	speech(registry, catalog);
	registry.register(new FixtureVisual());
	registry.register(new PaidFixture());
	for (const capability of [
		CAPABILITIES.textToSpeech,
		CAPABILITIES.videoGeneration,
		CAPABILITIES.musicGeneration,
		CAPABILITIES.soundEffectGeneration,
	])
		catalog.add({
			id: `paid-${capability}`,
			capability,
			served_by: "fixture-paid",
			label: "Paid",
			languages: ["ko", "en"],
			default_for: [],
			params: { voice_mode: "preset", default_voice: { ko: "x", en: "x" } },
		});
	for (const [id, capability] of [
		["fixture-image", CAPABILITIES.imageGeneration],
		["fixture-video", CAPABILITIES.videoGeneration],
		["fixture-music", CAPABILITIES.musicGeneration],
		["fixture-sfx", CAPABILITIES.soundEffectGeneration],
	] as const)
		catalog.add({
			id,
			capability,
			served_by: "fixture-visual",
			label: id,
			languages: [],
			default_for: [],
			params: id === "fixture-sfx" ? { sample_rate: 32_000 } : {},
		});
}
