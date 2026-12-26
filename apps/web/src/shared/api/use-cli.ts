// The daemon's name for the CLI (`cli` of /health, shared/lib/cli-hint.ts), read once and kept for every command the
// page shows. Reading starts when the page loads this module, so it is usually there before a command is drawn.
import { useCallback, useSyncExternalStore } from "react";
import {
	cliCommand,
	cliMenuNote,
	type DaemonCli,
	parseDaemonCli,
} from "@/shared/lib/cli-hint.ts";
import { daemon } from "./daemon.ts";

let known: DaemonCli | null = null;
const listeners = new Set<() => void>();

function read(): void {
	daemon
		.health()
		.then((health) => {
			known = parseDaemonCli(health.cli);
			for (const l of [...listeners]) l();
		})
		.catch(() => {
			// not answered: the commands keep the unnamed form, the next page load asks again
		});
}
if (typeof window !== "undefined") read();

const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};

export interface CliHint {
	/** `rest` as a command in the daemon's name for the CLI. */
	command(rest: string): string;
	/** Where the app's terminal command comes from, or null (a checkout, or a daemon that did not say). */
	menuNote: string | null;
	/** `text` and, in fishcut.app, the menu note after it. */
	withMenuNote(text: string): string;
}

export function useCli(): CliHint {
	const cli = useSyncExternalStore(
		subscribe,
		() => known,
		() => null,
	);
	const command = useCallback((rest: string) => cliCommand(cli, rest), [cli]);
	const menuNote = cliMenuNote(cli);
	return {
		command,
		menuNote,
		withMenuNote: (text) => (menuNote ? `${text} ${menuNote}` : text),
	};
}
