import { expect, test } from "bun:test";
import type {
	DiscoveredModel,
	ModelPrice,
	ProviderDiscovery,
} from "@fishcut/core/providers";
import {
	estimatedCostText,
	executableOptions,
	unavailable,
} from "../src/widgets/generation/lib/generation.ts";

const model = {
	id: "test",
	provider_model_id: "test",
	label: "Test",
	capability: "image_generation",
	languages: [],
	source: "local",
	folder_configurable: false,
	supported: true,
	availability: "installed",
	reason: null,
	options: [
		{ id: "size", label: "Size", type: "enum", executable: true },
		{ id: "preview", label: "Preview", type: "boolean", executable: false },
	],
} as DiscoveredModel;
const provider = {
	runs: "local",
	tools: "available",
	connection: "connected",
} as ProviderDiscovery;
test("generation never treats configured local models as installed", () => {
	expect(unavailable(provider, model)).toBeNull();
	expect(
		unavailable(provider, { ...model, availability: "unknown" }),
	).toContain("확인");
	expect(
		unavailable(provider, { ...model, availability: "missing" }),
	).toContain("설치");
	expect(unavailable({ ...provider, tools: "missing" }, model)).toContain(
		"도구",
	);
});
test("cloud generation requires a verified connection and supported model", () => {
	expect(
		unavailable({ ...provider, runs: "api", connection: "unchecked" }, model),
	).toContain("확인");
	expect(
		unavailable({ ...provider, runs: "api", connection: "key_missing" }, model),
	).toContain("키");
	expect(
		unavailable(provider, {
			...model,
			supported: false,
			reason: "adapter missing",
		}),
	).toBe("adapter missing");
});
test("only executable fields from the current model reach selection", () => {
	expect(
		executableOptions(model, {
			size: "wide",
			preview: true,
			previous_model_field: 123,
		}),
	).toEqual({ size: "wide" });
});

test("catalog cloud models with a configured key can run where free verification is unavailable", () => {
	const cloud = {
		...provider,
		runs: "api" as const,
		connection: "unsupported" as const,
	};
	expect(
		unavailable(cloud, { ...model, source: "catalog" }, false),
	).not.toBeNull();
	expect(unavailable(cloud, { ...model, source: "catalog" }, true)).toBeNull();
	expect(unavailable(cloud, { ...model, source: "live" }, true)).not.toBeNull();
});

test("speech voice and cleared enum stay out of immutable model options", () => {
	const speech = {
		...model,
		options: [
			...model.options,
			{ id: "voice", label: "Voice", type: "enum" as const, executable: true },
		],
	};
	expect(executableOptions(speech, { voice: "actor", size: "" })).toEqual({});
});

test("generation options satisfy the real discovery selection service for voice and reset enum", async () => {
	const { mkdtempSync, rmSync } = await import("node:fs");
	const { ProviderDiscoveryService } = await import(
		"../../server/src/provider-discovery.ts"
	);
	const {
		ElevenLabsProvider,
		OpenRouterProvider,
		ProviderRegistry,
		ModelCatalog,
	} = await import("@fishcut/core/providers");
	const dir = mkdtempSync("/tmp/fishcut-generation-contract.");
	const fake: typeof fetch = Object.assign(
		async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/images/models"))
				return Response.json({
					data: [
						{
							id: "test-image",
							name: "Image",
							supported_parameters: {
								quality: { type: "enum", values: ["high"] },
							},
						},
					],
				});
			if (url.includes("/models"))
				return Response.json([
					{
						model_id: "test-speech",
						name: "Speech",
						can_do_text_to_speech: true,
					},
				]);
			return Response.json({
				voices: [{ voice_id: "actor", name: "Actor" }],
				has_more: false,
			});
		},
		{ preconnect: fetch.preconnect },
	);
	const speech = new ElevenLabsProvider({
		keys: () => "fixture-key",
		fetch: fake,
	});
	const image = new OpenRouterProvider({
		keys: () => "fixture-key",
		fetch: fake,
	});
	const service = new ProviderDiscoveryService(
		{
			registry: new ProviderRegistry().register(speech).register(image),
			catalog: ModelCatalog.shipped(),
		},
		dir,
	);
	try {
		const speechModel = (await service.refresh(speech.id)).models[0];
		const imageModel = (await service.refresh(image.id)).models[0];
		if (!speechModel || !imageModel)
			throw new Error("missing discovered fixture models");
		expect(() =>
			service.select(speech.id, speechModel.id, { voice: "actor" }),
		).toThrow();
		expect(
			service.select(
				speech.id,
				speechModel.id,
				executableOptions(speechModel, { voice: "actor" }),
			).capability,
		).toBe("text_to_speech");
		expect(() =>
			service.select(image.id, imageModel.id, { quality: "" }),
		).toThrow();
		expect(
			service.select(
				image.id,
				imageModel.id,
				executableOptions(imageModel, { quality: "" }),
			).capability,
		).toBe("image_generation");
		expect(
			service.select(
				image.id,
				imageModel.id,
				executableOptions(imageModel, { quality: "high" }),
			).capability,
		).toBe("image_generation");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("audio preview keeps subsecond precision and unknown durations distinct", async () => {
	const { audioTime } = await import(
		"../src/widgets/generation/ui/AudioPreview.tsx"
	);
	expect(audioTime(0.691021)).toBe("0.7초");
	expect(audioTime(Number.NaN)).toBe("--");
	expect(audioTime(Number.POSITIVE_INFINITY)).toBe("--");
});

test("the estimate next to the paid confirmation follows the text, the picked option and the price's age, and says 모름 when it cannot know (#1888)", () => {
	const today = new Date("2026-11-30T09:00:00Z");
	const price = (extra: Partial<ModelPrice>): ModelPrice => ({
		unit: "image",
		usd: 0,
		source_url: "https://example.com/pricing",
		checked_on: "2026-11-30",
		...extra,
	});
	const speech = {
		price: price({ unit: "character", per: 1000, usd: 0.08 }),
	} as Pick<DiscoveredModel, "price" | "price_defaults">;
	// 2,500 characters at $0.08 per 1,000
	expect(
		estimatedCostText("audio", speech, "가".repeat(2500), "ko", {}, today),
	).toBe("예상 금액 약 $0.2");
	// the text's edges do not count
	expect(estimatedCostText("audio", speech, "  abcd  ", "ko", {}, today)).toBe(
		"예상 금액 약 $0.0003",
	);
	const video = {
		price: price({
			unit: "second",
			option_usd: {
				option: "resolution",
				values: { "720p": 0.1, "1080p": 0.15 },
			},
		}),
		price_defaults: { resolution: "720p", duration: 5 },
	} as Pick<DiscoveredModel, "price" | "price_defaults">;
	expect(estimatedCostText("video", video, "x", "ko", {}, today)).toBe(
		"예상 금액 약 $0.5",
	);
	expect(
		estimatedCostText(
			"video",
			video,
			"x",
			"ko",
			{ resolution: "1080p", duration: "10" },
			today,
		),
	).toBe("예상 금액 약 $1.5");
	const image = { price: price({ unit: "image", usd: 0.04 }) } as Pick<
		DiscoveredModel,
		"price" | "price_defaults"
	>;
	expect(estimatedCostText("image", image, "x", "ko", {}, today)).toBe(
		"예상 금액 약 $0.04",
	);
	// no price, an old price, and a unit this panel cannot count are 모름
	expect(estimatedCostText("image", {}, "x", "ko", {}, today)).toBe(
		"예상 금액 모름",
	);
	expect(
		estimatedCostText(
			"image",
			{
				price: price({ unit: "image", usd: 0.04, checked_on: "2026-01-01" }),
			} as never,
			"x",
			"ko",
			{},
			today,
		),
	).toBe("예상 금액 모름");
	expect(estimatedCostText("image", speech, "x", "ko", {}, today)).toBe(
		"예상 금액 모름",
	);
	// the characters are those of the spoken form the daemon sends (core `callCounts`): "12시간" is read
	// "열두 시간", 5 characters, not 4
	const perChar = {
		price: price({ unit: "character", per: 1000, usd: 1 }),
	} as Pick<DiscoveredModel, "price" | "price_defaults">;
	expect(estimatedCostText("audio", perChar, "12시간", "ko", {}, today)).toBe(
		"예상 금액 약 $0.005",
	);
	// music and sound effects count one request; a length option is not a quantity, so a price by the second is 모름
	const perRequest = {
		price: price({ unit: "request", usd: 0.3 }),
	} as Pick<DiscoveredModel, "price" | "price_defaults">;
	const perSecond = {
		price: price({ unit: "second", usd: 0.1 }),
		price_defaults: { duration: 10 },
	} as Pick<DiscoveredModel, "price" | "price_defaults">;
	for (const kind of ["music", "sfx"] as const) {
		expect(estimatedCostText(kind, perRequest, "x", "ko", {}, today)).toBe(
			"예상 금액 약 $0.3",
		);
		expect(
			estimatedCostText(kind, perSecond, "x", "ko", { duration: 10 }, today),
		).toBe("예상 금액 모름");
	}
});

test("the estimate shows 4 decimals, and a paid call under $0.0001 reads $0.0001 미만 instead of 약 $0 (#1925)", () => {
	const today = new Date("2026-11-30T09:00:00Z");
	// one image at the given price: the estimate is exactly that price
	const imageAt = (usd: number) =>
		estimatedCostText(
			"image",
			{
				price: {
					unit: "image",
					usd,
					source_url: "https://example.com/pricing",
					checked_on: "2026-11-30",
				},
			} as Pick<DiscoveredModel, "price" | "price_defaults">,
			"x",
			"ko",
			{},
			today,
		);
	// free stays as it was
	expect(imageAt(0)).toBe("예상 금액 약 $0");
	// above 0 and under $0.0001, round-down and round-up side of 0.00005 alike
	for (const usd of [
		0.000001, 0.00004, 0.000049, 0.00005, 0.000051, 0.000099,
	]) {
		expect(imageAt(usd)).toBe("예상 금액 $0.0001 미만");
	}
	// $0.0001 and above keep 4 decimals
	expect(imageAt(0.0001)).toBe("예상 금액 약 $0.0001");
	expect(imageAt(0.000101)).toBe("예상 금액 약 $0.0001");
	expect(imageAt(0.000149)).toBe("예상 금액 약 $0.0001");
	expect(imageAt(0.0002)).toBe("예상 금액 약 $0.0002");
	// the issue's own example: 6 characters at $0.04 per 1,000 is $0.00024
	const speech = {
		price: {
			unit: "character",
			per: 1000,
			usd: 0.04,
			source_url: "https://example.com/pricing",
			checked_on: "2026-11-30",
		},
	} as Pick<DiscoveredModel, "price" | "price_defaults">;
	expect(
		estimatedCostText("audio", speech, "가나다라마바", "ko", {}, today),
	).toBe("예상 금액 약 $0.0002");
	// one character is $0.00004: under the floor
	expect(estimatedCostText("audio", speech, "가", "ko", {}, today)).toBe(
		"예상 금액 $0.0001 미만",
	);
});
