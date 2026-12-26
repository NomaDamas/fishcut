// User-owned immutable model selections shared by daemon and job workers. No API credentials.
import { readFileSync } from "node:fs";
import type { ModelEntry } from "./catalog.ts";
import type { ProviderConfig } from "./discovery-types.ts";
export const PROVIDER_SETTINGS_ENV = "FISHCUT_PROVIDER_SETTINGS";
export const PROVIDER_SETTINGS_FILE = "provider-settings.json";
export interface ProviderSettings {
	schema: 1;
	configs: Record<string, ProviderConfig>;
	selected: ModelEntry[];
}
export function readProviderSettings(file?: string): ProviderSettings {
	if (!file) return { schema: 1, configs: {}, selected: [] };
	try {
		const data = JSON.parse(readFileSync(file, "utf8"));
		if (
			data?.schema !== 1 ||
			!data.configs ||
			typeof data.configs !== "object" ||
			!Array.isArray(data.selected)
		)
			throw new Error("invalid provider settings");
		return data as ProviderSettings;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { schema: 1, configs: {}, selected: [] };
		throw error;
	}
}
