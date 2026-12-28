import { describe, expect, test } from "bun:test";
import type { ProviderDiscovery } from "@fishcut/core/providers";
import {
	executionOptions,
	matchingModels,
	providerStatus,
} from "../src/shared/ui/ProviderBrowser.tsx";

const provider: ProviderDiscovery = {
	id: "fake",
	label: "Fixture",
	runs: "api",
	capabilities: ["text_to_speech"],
	connection: "connected",
	tools: "unknown",
	source: "cache",
	checked_at: "2026-11-14T00:00:00Z",
	stale: true,
	complete: true,
	next_cursor: null,
	retry_after: null,
	error: null,
	config: { model_paths: {} },
	models: [
		{
			id: "voice-a",
			provider_model_id: "remote/voice:a",
			label: "Voice A",
			capability: "text_to_speech",
			languages: ["en"],
			source: "live",
			supported: true,
			folder_configurable: false,
			availability: "unknown",
			reason: null,
			options: [
				{
					id: "voice",
					label: "목소리",
					type: "enum",
					executable: true,
					values: [
						{ id: "voice-a", label: "Alice", languages: ["en"] },
						...Array.from({ length: 35 }, (_, i) => ({
							id: `voice-${i}`,
							label: `목소리 ${i}`,
							languages: [i % 2 ? "ko" : "en"],
						})),
					],
				},
				{
					id: "speed",
					label: "속도",
					type: "number",
					min: 0.5,
					max: 2,
					executable: true,
				},
			],
		},
	],
};
describe("common discovery selection", () => {
	test("runtime-only and model-less local providers report checked tools without claiming model files", () => {
		const runtime = {
			...provider,
			runs: "local" as const,
			tools: "available" as const,
			stale: false,
			models: provider.models.map((m) => ({
				...m,
				capability: "visual_manim",
				availability: "unknown" as const,
			})),
		};
		expect(providerStatus(runtime)).toBe("도구 확인됨");
		expect(providerStatus({ ...runtime, models: [] })).toBe("도구 확인됨");
	});
	test("filters capability and language without hiding cached metadata", () => {
		expect(matchingModels([provider], "text_to_speech", "en")[0]?.stale).toBe(
			true,
		);
		expect(matchingModels([provider], "alignment", "")).toEqual([]);
		expect(matchingModels([provider], undefined, "alice")).toHaveLength(1);
	});
	test("voice remains a speech job field while executable options reach immutable model selection", () => {
		expect(
			executionOptions({ voice: "voice-a", speed: 1.1, normalize: true }),
		).toEqual({ speed: 1.1, normalize: true });
	});
});

export { provider };
