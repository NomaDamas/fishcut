// Fake VisualStage3d provider for tests: a real subprocess through the LocalProvider file contract, no Blender or
// Unity. Each cut becomes a small VP9 alpha WebM made by ffmpeg (an opaque square on a transparent frame).
// FISHCUT_FAKE_STAGE3D_DELAY_MS holds each run so a test can see the placeholders while it "renders".
// Load into a daemon with FISHCUT_PROVIDER_MODULES=<this file>.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import type { ProviderRegistry, RunContext } from "../provider.ts";
import type {
	Stage3dRequest,
	Stage3dResult,
	VisualStage3d,
} from "../visual/types.ts";

const CLI = join(import.meta.dir, "fake-stage3d-cli.ts");

export class FakeStage3dProvider
	extends LocalProvider
	implements VisualStage3d
{
	constructor(readonly id = "fake-stage3d") {
		super();
	}
	readonly label = "Fake 3D stage (ffmpeg alpha squares)";
	readonly capabilities = [CAPABILITIES.visualStage3d];

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, files.request, files.result];
	}

	renderStage3d(req: Stage3dRequest, ctx: RunContext): Promise<Stage3dResult> {
		return this.exchange<Stage3dResult>(
			"stage3d",
			{
				stage3d: req.stage3d,
				only: req.only ?? [],
				out: req.out,
				alternate: this.id === "fake-stage3d-alt",
				short: req.model.id === "fake-stage3d-short",
			},
			ctx,
		);
	}
}

export const FAKE_STAGE3D_MODEL = {
	id: "fake-stage3d-model",
	capability: CAPABILITIES.visualStage3d,
	served_by: "fake-stage3d",
	label: "Fake 3D stage model",
	languages: ["ko", "en"],
	default_for: [],
	// its cuts are kit cuts (the editor offers the kit's modules, #837); it draws squares whatever they pick
	params: { stage3d_file: "kit-cuts", renderer_version: "1" },
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeStage3dProvider());
	catalog.add(FAKE_STAGE3D_MODEL);
	catalog.add({ ...FAKE_STAGE3D_MODEL, id: "fake-stage3d-short" });
	registry.register(new FakeStage3dProvider("fake-stage3d-alt"));
	catalog.add({
		...FAKE_STAGE3D_MODEL,
		id: "fake-stage3d-alt-model",
		served_by: "fake-stage3d-alt",
		params: {
			...FAKE_STAGE3D_MODEL.params,
			renderer_version:
				process.env.FISHCUT_FAKE_STAGE3D_RUST === "1" ? "rust-1" : "lavfi-1",
		},
	});
}
