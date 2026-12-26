#!/usr/bin/env bun
// CLI entry: bun apps/cli/main.ts <command> [options]   (see src/cli.ts USAGE)
// Exit codes: 0 ok, 1 error (the error object says why), 2 usage without a command (`capcut check` also answers a wrong
// command line with 2, and `stage check` a blocked step).
import { run } from "./src/cli.ts";

// A pipe takes a write in pieces (64 KiB at a time): exit only after every write has been handed to the reader, or
// the rest of a large answer is lost.
const writes: Promise<void>[] = [];
const emit = (stream: NodeJS.WriteStream, text: string) => {
	writes.push(
		new Promise<void>((done) => stream.write(`${text}\n`, () => done())),
	);
};

const args = Bun.argv.slice(2);
const code =
	args[0] === "skills" && args[1] === "run"
		? await (await import("./src/skill-script.ts")).skillScriptCommand(
				args.slice(2),
			)
		: (args.length === 0 || (args.length === 1 && args[0] === "--yolo")) &&
				process.stdin.isTTY &&
				process.stdout.isTTY
			? await (await import("./src/chat.ts")).chat({ yolo: args.length === 1 })
			: await run(args, {
					out: (text) => emit(process.stdout, text),
					err: (text) => emit(process.stderr, text),
					stdin: () => new Response(Bun.stdin.stream()).text(),
					stdinStream: () => Bun.stdin.stream(),
					cwd: process.cwd(),
				});
await Promise.all(writes);
process.exit(code);
