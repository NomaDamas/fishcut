// The state of a local model in the list (#1666): `missing` until the files 모델 받기 fetches are on this machine. The
// model cache is a folder of this test's own, so the answers do not depend on what the machine that runs it has.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "./capabilities.ts";
import { ModelCatalog, type ModelEntry } from "./catalog.ts";
import { listModels, modelState } from "./listing.ts";
import { LocalProvider } from "./local.ts";
import { ProviderRegistry } from "./provider.ts";
import { createDefaultProviders } from "./setup.ts";
import { useHub, writeModel } from "./test/fake-hf.ts";

const root = mkdtempSync("/tmp/fc-listing-");
const hub = join(root, "hub");
const leaveHub = useHub(hub);
afterAll(() => {
	leaveHub();
	rmSync(root, { recursive: true, force: true });
});

test("a model whose files are not on this machine is missing, and configured once they are", async () => {
	const set = createDefaultProviders();
	const states = () =>
		Object.fromEntries(
			listModels(set)
				.filter((m) => m.runs === "local")
				.map((m) => [m.id, m.state]),
		);
	const fetched = [
		"supertonic-3",
		"qwen3-tts-customvoice-1.7b",
		"qwen3-tts-base-1.7b",
	];
	const none = states();
	for (const id of [...fetched, "htdemucs"]) expect(none[id]).toBe("missing");
	// a provider that does not look at its files says nothing about them
	expect(none["whisper-large-v3-turbo"]).toBe("configured");
	for (const id of fetched) {
		await writeModel(hub, id);
		expect(states()[id]).toBe("configured");
	}
	expect(states().htdemucs).toBe("missing");
});

test("only a model that 모델 받기 can fetch is missing: a tool the person sets up is not", () => {
	class Folder extends LocalProvider {
		readonly id = "folder";
		readonly label = "Folder";
		readonly capabilities = [CAPABILITIES.imageGeneration];
		protected command() {
			return [];
		}
		override inspectModel(model: ModelEntry) {
			return {
				...super.inspectModel(model),
				availability: "missing" as const,
			};
		}
	}
	const entry = (
		id: string,
		weights?: string[],
		params: ModelEntry["params"] = {},
	): ModelEntry => ({
		id,
		capability: CAPABILITIES.imageGeneration,
		served_by: "folder",
		label: id,
		languages: ["ko"],
		default_for: [],
		params,
		...(weights ? { weights } : {}),
	});
	const set = {
		registry: new ProviderRegistry().register(new Folder()),
		catalog: new ModelCatalog([entry("own"), entry("fetched", ["a/b"])]),
	};
	expect(modelState(set, entry("own"))).toBe("configured");
	expect(modelState(set, entry("fetched", ["a/b"]))).toBe("missing");
	// a folder the person named for a model is theirs to fill: what is fetched goes to the shared cache, not there
	expect(
		modelState(set, entry("picked", ["a/b"], { local_path: "/nowhere" })),
	).toBe("configured");
});
