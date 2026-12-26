// How the page names a command (#2351). The page cannot know whether the person runs fishcut.app (`fishcut`, once its
// menu has made the terminal command) or a checkout (`./fishcut`), so the daemon says it once: `cli` of its build
// (`Daemon.build()`, in `/health` and the presence `hello`; packages/core/addons `programCliName`, `terminalMenuItem`).
// Every command the page shows is spelled from that value; the page defines no name or menu wording of its own except
// the one for a daemon that does not say (`UNNAMED_CLI`).
import { tr } from "./page-language.ts";

/** What the daemon says: the CLI's name in a hint, and the app menu item that makes the app's command (null in a checkout). */
export interface DaemonCli {
	name: string;
	menu: string | null;
}

/**
 * The name shown before the daemon has answered and by a daemon older than #2351, which sends no `cli`. It is the
 * product's command word (docs/glossary.md); a checkout's `./fishcut` needs the prefix a current daemon adds, and an
 * older daemon already gets the build banner.
 */
export const UNNAMED_CLI = "fishcut";

/** The `cli` of a daemon answer, or null when it has none (an older daemon) or a wrong one. */
export function parseDaemonCli(value: unknown): DaemonCli | null {
	if (typeof value !== "object" || value === null) return null;
	const { name, menu } = value as { name?: unknown; menu?: unknown };
	if (typeof name !== "string" || name === "") return null;
	return { name, menu: typeof menu === "string" && menu !== "" ? menu : null };
}

/** `rest` as a command: the daemon's name for the CLI, then the arguments. */
export const cliCommand = (cli: DaemonCli | null, rest: string): string =>
	`${cli?.name ?? UNNAMED_CLI} ${rest}`;

/** Where the app's terminal command comes from; null in a checkout, which has none to make. */
export const cliMenuNote = (cli: DaemonCli | null): string | null =>
	cli?.menu
		? tr(
				`터미널 명령이 없으면 앱 메뉴 「${cli.menu}」로 먼저 만드세요.`,
				`If the terminal command is missing, make it first from the app menu: ${cli.menu}.`,
			)
		: null;
