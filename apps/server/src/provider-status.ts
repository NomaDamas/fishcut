// When a model last finished a job (#304): `<data dir>/provider-status.json`, model id -> ISO time. Only ids and
// times; no key names, no values, no prompts. A worker records a success, the daemon reads the file for the model
// list (`GET /api/models`, the CLI's `models`).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeDiagnostic } from "./errors.ts";
import { atomicWriteFile } from "./storage.ts";

export const PROVIDER_STATUS_FILE = "provider-status.json";

export function readLastSuccess(dataDir: string): {
	[modelId: string]: string;
} {
	const file = join(dataDir, PROVIDER_STATUS_FILE);
	if (!existsSync(file)) return {};
	try {
		const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
		if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
		return Object.fromEntries(
			Object.entries(v).filter(([, t]) => typeof t === "string"),
		) as { [modelId: string]: string };
	} catch (error) {
		console.error("provider status could not be read", {
			file,
			error: safeDiagnostic(error),
		});
		return {};
	}
}

export function recordSuccess(
	dataDir: string,
	modelId: string,
	now: Date = new Date(),
): void {
	const all = { ...readLastSuccess(dataDir), [modelId]: now.toISOString() };
	atomicWriteFile(
		join(dataDir, PROVIDER_STATUS_FILE),
		`${JSON.stringify(all, null, 1)}\n`,
		0o600,
	);
}
