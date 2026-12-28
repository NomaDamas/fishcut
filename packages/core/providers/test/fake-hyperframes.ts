// Fake HyperFrames for tests: the real HyperFramesProvider and composition-cli.ts over a fake binary
// (fake-hyperframes-bin.sh). `fakeHyperFramesRuntime()` writes a copy of the real runtime file
// (providers/visual/hyperframes/runtime.json) whose `bin` names the fake, so the environment and flags under test are the
// shipped ones. Load into a daemon with FISHCUT_PROVIDER_MODULES=<this file>; it registers provider
// `fake-hyperframes` and model `fake-hyperframes-model`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import type { ProviderRegistry } from "../provider.ts";
import {
	HYPERFRAMES_RUNTIME,
	HyperFramesProvider,
} from "../visual/hyperframes.ts";

export const FAKE_HYPERFRAMES_BIN = join(
	import.meta.dir,
	"fake-hyperframes-bin.sh",
);

/** Writes `<dir>/runtime.json` (default: a per-process temp folder) and returns its path. */
export function fakeHyperFramesRuntime(
	dir = join(tmpdir(), `fc-fake-hyperframes-${process.pid}`),
): string {
	mkdirSync(dir, { recursive: true });
	const real = JSON.parse(readFileSync(HYPERFRAMES_RUNTIME, "utf8"));
	const file = join(dir, "runtime.json");
	writeFileSync(file, JSON.stringify({ ...real, bin: FAKE_HYPERFRAMES_BIN }));
	return file;
}

export const FAKE_HYPERFRAMES_MODEL = {
	id: "fake-hyperframes-model",
	capability: CAPABILITIES.visualComposition,
	served_by: "fake-hyperframes",
	label: "Fake HyperFrames (ffmpeg clip)",
	languages: ["ko", "en"],
	default_for: [],
	params: { browser_gpu: "software", quality: "delivery" },
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(
		new HyperFramesProvider({
			id: "fake-hyperframes",
			runtime: fakeHyperFramesRuntime(),
		}),
	);
	catalog.add(FAKE_HYPERFRAMES_MODEL);
}
