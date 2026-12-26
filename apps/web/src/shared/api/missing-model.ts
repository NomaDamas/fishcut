import { DaemonError } from "./daemon-transport.ts";

/** The model a job was refused for because its files are not on this machine (the daemon's `requireModelFiles`, #1666). */
export function missingModelId(failure: unknown): string | undefined {
	if (!(failure instanceof DaemonError) || failure.code !== "model_missing")
		return undefined;
	const { model } = (failure.body.details ?? {}) as { model?: unknown };
	return typeof model === "string" ? model : undefined;
}
