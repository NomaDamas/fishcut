// `agent providers login <ID> [--wait]` (#2590): an account sign-in at a model provider from a terminal. The daemon runs
// it (apps/server/src/pi-sign-in.ts) and hands the address, and the code some services give with it (#2794), to the Unix
// socket only; the person opens it. `--wait` asks once a second how it went, as `publish connect --wait` does.
import { constants } from "node:os";
import type { PiAgentProvider, PiAgentSignIn } from "@fishcut/core/agent";
import { cliCommand, type DaemonClient, failure } from "./client.ts";
import { terminalLines } from "./terminal.ts";

const PATH = "/api/agent/sign-in";
/** Ctrl-C, a program that ends this one, and a terminal window that is closed. */
const LEAVING = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** What the person does with a sign-in that started. One without a code comes back to this computer by itself. */
const steps = ({
	id,
	provider,
	url,
	user_code: code,
	needs_code,
}: PiAgentSignIn) =>
	[
		`sign-in ${id}`,
		`open this address in a browser${code ? "" : " on this computer"} and say yes: ${url}`,
		...(code
			? [
					needs_code
						? `it asks for this code: ${code}`
						: `say yes only when the page shows this code: ${code}`,
				]
			: []),
		...(provider === "github-copilot"
			? ["your yes also turns on the models your account has not turned on yet"]
			: []),
	].map(terminalLines);

/** A sign-in tells nothing of a plan: only an account whose models are all off shows it now, another in the first turn. */
async function signedIn(client: DaemonClient, id: string): Promise<string> {
	const { providers } = await client.requestOk("GET", "/api/agent/providers");
	const made = (providers as PiAgentProvider[]).find((p) => p.id === id);
	return made?.models.length === 0
		? `connected ${id}, but this account has no model to use: check its plan and its organization's settings`
		: `connected ${id}. ${cliCommand(["agent", "default-model", `${id}/<model>`]).next_command} makes one of its models the default`;
}

export async function loginProvider(
	client: DaemonClient,
	provider: string,
	options: { wait: boolean; notice(text: string): void },
): Promise<{ value: { [key: string]: unknown }; human: string }> {
	const again = ["agent", "providers", "login", provider];
	// a sign-in under way holds the port that the Codex CLI and Pi sign in with too: leaving gives it back
	let left: Promise<void> | undefined;
	const leave = (signal: (typeof LEAVING)[number]) => {
		left = client
			.request("DELETE", PATH)
			.catch(() => {})
			.then(() => process.exit(128 + constants.signals[signal]));
	};
	for (const signal of LEAVING) process.once(signal, leave);
	try {
		const answer = await client.requestOk("POST", PATH, { provider });
		const started = answer.sign_in as PiAgentSignIn;
		if (!started.url)
			throw failure(
				"sign_in_canceled",
				"the sign-in was canceled or replaced before it had an address to open",
				{ next: again },
			);
		const lines = steps(started);
		if (!options.wait)
			return {
				value: answer,
				human: [
					...lines,
					`then: ${cliCommand(["agent", "providers", "list"]).next_command} (or ${cliCommand([...again, "--wait"]).next_command} next time to wait for it)`,
				].join("\n"),
			};
		options.notice(lines.join("\n"));
		for (;;) {
			await Bun.sleep(1000);
			const now = (await client.requestOk("GET", PATH))
				.sign_in as PiAgentSignIn | null;
			if (now?.id !== started.id)
				throw failure(
					"sign_in_replaced",
					"this sign-in is over: another one was started, or the daemon was",
					{ next: again },
				);
			if (now.status === "connected")
				return {
					value: { ok: true, sign_in: now },
					human: await signedIn(client, provider),
				};
			if (now.status !== "waiting")
				throw failure(
					now.error?.code ?? "sign_in_canceled",
					now.error?.message ?? "the sign-in was canceled",
					{ next: again },
				);
		}
	} finally {
		for (const signal of LEAVING) process.off(signal, leave);
		// the canceled sign-in ends the work above with an error; the signal says how the program ends
		await left;
	}
}
