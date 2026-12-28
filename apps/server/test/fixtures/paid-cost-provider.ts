// A paid API provider for the cost tests (#1888): priced models, and every call it receives is appended to the file
// named by FIXTURE_CALL_LOG, so a test can tell "refused before any call" from "called". Real (tiny) media, no network.
import { appendFileSync } from "node:fs";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { ModelCatalog, ModelPrice } from "@fishcut/core/providers";
import {
	ApiProvider,
	CAPABILITIES,
	type ImageRequest,
	type ProviderRegistry,
	type RunContext,
	type SynthesisRequest,
	type SynthesisResult,
	type TextToSpeech,
	type VideoRequest,
} from "@fishcut/core/providers";
import {
	FakeTtsProvider,
	registerProviders as speech,
} from "../../../../packages/core/providers/test/fake-speech.ts";

const today = new Date().toISOString().slice(0, 10);
const source_url = "https://example.com/pricing";
const fresh = (p: Omit<ModelPrice, "source_url" | "checked_on">): ModelPrice =>
	({ ...p, source_url, checked_on: today }) as ModelPrice;

const note = (what: string) => {
	const log = process.env.FIXTURE_CALL_LOG;
	if (log) appendFileSync(log, `${what}\n`);
};

async function ffmpegMedia(out: string, video: boolean, ctx: RunContext) {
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
			out,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	ctx.signal?.addEventListener("abort", () => proc.kill(), { once: true });
	if ((await proc.exited) !== 0)
		throw new Error(await new Response(proc.stderr).text());
	return { path: out, bytes: Bun.file(out).size };
}

class PaidCost extends ApiProvider implements TextToSpeech {
	readonly id = "fixture-paid-cost";
	readonly label = "Paid cost fixture";
	readonly keyName = "FIXTURE_COST_KEY";
	readonly paid = true;
	readonly capabilities = [
		CAPABILITIES.textToSpeech,
		CAPABILITIES.imageGeneration,
		CAPABILITIES.videoGeneration,
	];
	readonly #tts = new FakeTtsProvider();
	constructor() {
		super({ keys: () => "fake-test-key" });
	}
	async synthesize(
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<SynthesisResult> {
		note(`tts ${req.model.id}`);
		return this.#tts.synthesize(req, ctx);
	}
	async generate(req: ImageRequest | VideoRequest, ctx: RunContext) {
		const video = req.model.capability === CAPABILITIES.videoGeneration;
		note(`${video ? "video" : "image"} ${req.model.id}`);
		return ffmpegMedia(req.out, video, ctx);
	}
}

const voices = [
	{ id: "x", label: "x" },
	{ id: "y", label: "y" },
];

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
) {
	speech(registry, catalog);
	registry.register(new PaidCost());
	const tts = (id: string, price?: ModelPrice) =>
		catalog.add({
			id,
			capability: CAPABILITIES.textToSpeech,
			served_by: "fixture-paid-cost",
			label: id,
			languages: ["ko", "en"],
			default_for: [],
			params: { voice_mode: "preset" },
			voices,
			...(price ? { price } : {}),
		});
	// $1 per 1,000 characters: a 4-character line costs $0.004
	tts("cost-tts", fresh({ unit: "character", per: 1000, usd: 1 }));
	tts("cost-tts-b", fresh({ unit: "character", per: 1000, usd: 2 }));
	// $0.01 per 1,000 characters: an estimate under $0.0001 (the screen shows "$0.0001 미만", #1925)
	tts("cost-tts-cheap", fresh({ unit: "character", per: 1000, usd: 0.01 }));
	tts("cost-tts-unpriced");
	tts("cost-tts-stale", {
		unit: "character",
		per: 1000,
		usd: 1,
		source_url,
		checked_on: "2020-01-01",
	});
	catalog.add({
		id: "cost-image",
		capability: CAPABILITIES.imageGeneration,
		served_by: "fixture-paid-cost",
		label: "cost-image",
		languages: [],
		default_for: [],
		params: {},
		price: fresh({ unit: "image", usd: 0.5 }),
	});
	for (const [id, price] of [
		[
			"cost-video",
			fresh({
				unit: "second",
				option_usd: {
					option: "resolution",
					values: { "720p": 0.1, "1080p": 0.15 },
				},
			}),
		],
		["cost-video-unpriced", undefined],
	] as const)
		catalog.add({
			id,
			capability: CAPABILITIES.videoGeneration,
			served_by: "fixture-paid-cost",
			label: id,
			languages: [],
			default_for: [],
			params: {
				generation_defaults: { resolution: "720p", duration: 5 },
			},
			...(price ? { price } : {}),
		});
}
