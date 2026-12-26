// `models`: the model list with where each runs and whether it can be used now (GET /api/models), and 모델 받기 (#1666):
//   models [--params {"capability":...}]    the list; its last line says how to fetch a model whose files are not here
//   models download <model id> [--wait]     fetch those files
// The daemon owns a download, so it goes on when this command ends, and asking again answers with the same one.
import { cliCommand, type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

interface ModelRow {
	id: string;
	capability: string;
	provider: string;
	runs: string | null;
	state: string;
	key_name: string | null;
	last_success_at: string | null;
}

interface Download {
	id: string;
	status: "queued" | "running" | "done" | "failed" | "canceled";
	progress: number;
	error: string | null;
}

export interface ModelOptions {
	wait: boolean;
	params?: { capability?: string };
	/** Where the progress of a followed download goes (not the answer: that is one line, or one JSON value). */
	say(line: string): void;
}

const fetchIt = (id: string) =>
	cliCommand(["models", "download", id, "--wait"]).next_command;

const line = (m: ModelRow) =>
	`${m.id.padEnd(28)} ${m.capability.padEnd(20)} ${(m.runs ?? "-").padEnd(6)} ${m.state}${m.key_name ? ` (${m.key_name})` : ""}${m.last_success_at ? `, last success ${m.last_success_at}` : ""}`;

function list(models: readonly ModelRow[]): string {
	const missing = models.find((m) => m.state === "missing");
	return [
		...models.map(line),
		...(missing ? [`fetch a missing one: ${fetchIt(missing.id)}`] : []),
	].join("\n");
}

const pending = (d: Download) =>
	d.status === "queued" || d.status === "running";
const percent = (d: Download) => Math.round(d.progress * 100);

/** The exit code is 1 for a download that failed or was stopped. */
export async function runModels(
	args: readonly string[],
	o: ModelOptions,
	client: DaemonClient,
): Promise<Output> {
	const [sub, id] = args;
	const capability = sub === undefined ? o.params?.capability : undefined;
	const listed = await client.requestOk(
		"GET",
		`/api/models${capability ? `?capability=${encodeURIComponent(capability)}` : ""}`,
	);
	const models = listed.models as ModelRow[];
	if (sub === undefined) return { value: listed, human: list(models) };
	if (sub !== "download" || !id || args.length !== 2)
		throw failure("usage", "models, or models download <model id> [--wait]", {
			next: ["models"],
		});
	const model = models.find((m) => m.id === id);
	if (!model)
		throw failure("unknown_model", `no model "${id}"`, { next: ["models"] });

	let answer = await client.requestOk(
		"POST",
		`/api/providers/${encodeURIComponent(model.provider)}/models/${encodeURIComponent(id)}/download`,
	);
	let now = answer.download as Download;
	let told = 0;
	while (o.wait && pending(now)) {
		await Bun.sleep(300);
		answer = await client.requestOk("GET", `/api/model-downloads/${now.id}`);
		now = answer.download as Download;
		const tenth = Math.floor(percent(now) / 10) * 10;
		if (pending(now) && tenth > told) {
			told = tenth;
			o.say(`${id} ${tenth}%`);
		}
	}
	return {
		value: answer,
		human: `${id} ${now.status} ${percent(now)}%${now.error ? ` error: ${now.error}` : ""}${pending(now) ? `, follow it: ${fetchIt(id)}` : ""}`,
		code: now.status === "failed" || now.status === "canceled" ? 1 : 0,
	};
}
