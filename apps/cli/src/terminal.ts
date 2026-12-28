// The text a person reads in a terminal. Words from a service, a program or a file name can hold characters that drive
// the terminal (clear it, hide a link, write over a line), and an error is where such words come out.
import type { Io } from "./cli.ts";

/** Control characters become spaces; a line break stays. (`terminalText` in cli.ts is for one line: it drops those too.) */
export const terminalLines = (text: string): string =>
	text
		.replace(/\r\n/g, "\n")
		// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters that drive a terminal
		.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, " ");

/**
 * The same output with every stderr line cleaned: one way out for errors, warnings and notices, whichever command writes
 * them. stdout is left alone, since `--json` goes there and its values must not change.
 */
export const cleanErrors = (io: Io): Io =>
	Object.assign(Object.create(io) as Io, {
		err: (text: string) => io.err(terminalLines(text)),
	});
