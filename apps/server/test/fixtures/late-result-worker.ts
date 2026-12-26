// Emit a finished file result, then let the parent deterministically cancel before process completion.
import { appendFileSync } from "node:fs";

const input = JSON.parse(await new Response(Bun.stdin.stream()).text());
if (input.params.started_file)
	appendFileSync(input.params.started_file, `${input.type}\n`);
process.on("SIGTERM", () => process.exit(0));
process.stdout.write(
	`${JSON.stringify({ event: "result", result: input.params.result })}\n`,
);
process.stdout.write(
	`${JSON.stringify({ event: "progress", fraction: 0.99, message: "result awaiting exit" })}\n`,
);
if (!input.params.exit_after_result) setInterval(() => {}, 1000);
