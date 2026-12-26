// Fake Manim for tests: the real ManimGlProvider and manim-cli.ts over a fake runner (fake-manim-runner.ts, ffmpeg
// test frames instead of ManimGL). Load into a daemon with FISHCUT_PROVIDER_MODULES=<this file>; it registers
// provider `fake-manimgl` and model `fake-manimgl-model`.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import type { ProviderRegistry } from "../provider.ts";
import { ManimGlProvider } from "../visual/manimgl.ts";

export const FAKE_MANIM_RUNNER = join(import.meta.dir, "fake-manim-runner.ts");

export const FAKE_MANIM_MODEL = {
	id: "fake-manimgl-model",
	capability: CAPABILITIES.visualManim,
	served_by: "fake-manimgl",
	label: "Fake ManimGL (ffmpeg test frames)",
	languages: ["ko", "en"],
	default_for: [],
	params: {},
};

export function fakeManimProvider(): ManimGlProvider {
	return new ManimGlProvider({
		id: "fake-manimgl",
		runner: ["bun", FAKE_MANIM_RUNNER],
	});
}

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(fakeManimProvider());
	catalog.add(FAKE_MANIM_MODEL);
}
