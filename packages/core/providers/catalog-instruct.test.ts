import { expect, test } from "bun:test";
import { ModelCatalog, modelSummary } from "./catalog.ts";
import { catalogModel } from "./discovery-metadata.ts";

test("instruction support matches shipped speech adapters and defaults off", () => {
	const catalog = ModelCatalog.shipped();
	for (const id of [
		"typecast-ssfm-v31",
		"typecast-ssfm-v21",
		"elevenlabs-multilingual-v2",
		"elevenlabs-flash-v2-5",
		"supertonic-3",
		"qwen3-tts-base-1.7b",
		"qwen3-tts-customvoice-1.7b",
	]) {
		const model = catalog.get(id);
		if (!model) throw new Error(`missing ${id}`);
		const supported = id === "qwen3-tts-customvoice-1.7b";
		expect(modelSummary(model).supports_instruct).toBe(supported);
		expect(catalogModel(model).supports_instruct).toBe(supported);
		expect(model.params.supports_instruct).toBeUndefined();
	}
});

test("invalid instruction capability metadata is refused", () => {
	const model = ModelCatalog.shipped().get("qwen3-tts-customvoice-1.7b");
	expect(
		() => new ModelCatalog([{ ...model, supports_instruct: "yes" }]),
	).toThrow("supports_instruct must be boolean");
});
