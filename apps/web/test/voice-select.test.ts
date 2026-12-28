import { expect, test } from "bun:test";
import { ModelCatalog, modelSummary } from "@fishcut/core/providers";
import { compatibleVoices } from "../src/shared/ui/VoiceSelect.tsx";
import { forLanguage } from "../src/widgets/short-steps/ui/VoiceSettings.tsx";

test("known voice language filters, missing language remains unknown-compatible", () => {
	expect(
		compatibleVoices(
			[
				{ id: "ko", label: "민지", languages: ["ko"] },
				{ id: "en", label: "Alice", languages: ["en"] },
				{ id: "unknown", label: "대진 / Daejin" },
			],
			"ko",
		).map((v) => v.id),
	).toEqual(["ko", "unknown"]);
});
test("narration list uses canonical latest display policy without hiding distinct local modes", () => {
	const models = ModelCatalog.shipped().list().map(modelSummary);
	const choices = forLanguage(models, "text_to_speech", "ko");
	expect(choices.some((m) => m.id === "typecast-ssfm-v31")).toBe(true);
	expect(choices.some((m) => m.id === "typecast-ssfm-v21")).toBe(false);
	expect(choices.some((m) => m.voice_mode === "clone")).toBe(true);
	expect(choices.some((m) => m.voice_mode === "preset")).toBe(true);
});

// 15f55a0a9: languages and latest flags decide which model can be selected no matter how the service orders the list.
test("every catalogue language sees exactly its current voice models in provider order", () => {
	const catalogue = ModelCatalog.shipped().list().map(modelSummary);
	const languages = new Set(catalogue.flatMap((m) => m.languages));
	for (const language of languages) {
		for (const rows of [catalogue, [...catalogue].reverse()]) {
			const expected = rows.filter(
				(m) =>
					m.capability === "text_to_speech" &&
					m.languages.includes(language) &&
					m.discovery_latest !== false,
			);
			expect(
				forLanguage(rows, "text_to_speech", language).map((m) => m.id),
				language,
			).toEqual(expected.map((m) => m.id));
		}
		const all = [...languages].map((lang, i) => ({
			id: `voice-${i}`,
			label: `name ${i}`,
			languages: [lang],
		}));
		const unknown = { id: "unreported", label: "Unnamed language" };
		expect(
			compatibleVoices([...all, unknown], language).map((v) => v.id),
		).toEqual([
			all.find((v) => v.languages.includes(language))?.id ?? "",
			unknown.id,
		]);
	}
});
