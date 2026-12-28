// What the macOS `security` program answers about an item when it is not there, and when the keychain gives no answer (#2900).
// The texts and codes are what macOS 27.2 gave; the words follow the system language, the names of the failing calls do not.
// `standInSecurity` puts a program that answers so on a PATH, for a daemon that a test starts.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ITEM_MISSING_EXIT = 44;

/** The search ran and found nothing. */
export const NOT_FOUND =
	"security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n";

/** A process that outlived its login session gets this for every item, those that are there too, with the exit code above. */
export const NO_ANSWER = `security: SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were not valid.\n${NOT_FOUND}`;

/** What a locked keychain says when asked for a value (`-w`), with nothing on stderr; whether the item is there it still tells. */
export const LOCKED_EXIT = 36;

interface Answer {
	readonly exit: number;
	readonly stderr?: string;
}

/** A folder with a `security` that gives these answers about every item; put it first on a new process's PATH. */
export function standInSecurity(
	dir: string,
	says: { readonly item: Answer; readonly value: Answer },
): string {
	const bin = join(dir, "security-bin");
	mkdirSync(bin, { recursive: true });
	for (const kind of ["item", "value"] as const)
		writeFileSync(join(bin, `${kind}.txt`), says[kind].stderr ?? "");
	const say = (kind: "item" | "value") =>
		`/bin/cat '${join(bin, `${kind}.txt`)}' >&2; exit ${says[kind].exit}`;
	writeFileSync(
		join(bin, "security"),
		`#!/bin/sh\ncase " $* " in *" -w "*) ${say("value")};; esac\n${say("item")}\n`,
		{ mode: 0o755 },
	);
	return bin;
}
