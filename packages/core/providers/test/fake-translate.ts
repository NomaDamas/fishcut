// Fake translation provider for tests (#1162): a real subprocess through the LocalProvider file contract, no model.
// It "translates" a line by looking it up in the JSON object named by FISHCUT_FAKE_TRANSLATIONS ({line: translation});
// a line it does not know comes back as "[<to>] <line>". Load into a daemon with FISHCUT_PROVIDER_MODULES=<this file>.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import type { ProviderRegistry, RunContext } from "../provider.ts";
import {
	checkTranslation,
	type Translation,
	type TranslationRequest,
	type TranslationResult,
} from "../translation/types.ts";

const CLI = join(import.meta.dir, "fake-translate-cli.ts");

export class FakeTranslateProvider
	extends LocalProvider
	implements Translation
{
	readonly id = "fake-translate";
	readonly label = "Fake translation (lines from a file)";
	readonly capabilities = [CAPABILITIES.translation];

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, files.request, files.result];
	}

	async translate(
		req: TranslationRequest,
		ctx: RunContext,
	): Promise<TranslationResult> {
		const raw = await this.exchange<TranslationResult>(
			"translate",
			{
				texts: [...req.texts],
				to: req.to,
				...(req.from ? { from: req.from } : {}),
			},
			ctx,
		);
		return checkTranslation(req, raw);
	}
}

export const FAKE_TRANSLATE_MODEL = {
	id: "fake-translate-model",
	capability: CAPABILITIES.translation,
	served_by: "fake-translate",
	label: "Fake translation model",
	languages: ["ko", "en"],
	default_for: [],
	params: {},
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeTranslateProvider());
	catalog.add(FAKE_TRANSLATE_MODEL);
}
