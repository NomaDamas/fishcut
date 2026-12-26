// A stand-in job worker for job-lifecycle.test.ts that does what the export worker did on cancel (#947 row 55):
// it starts a child in its own process group that takes a while to exit on SIGTERM (like ffmpeg finishing its file),
// and exits itself at once on SIGTERM without waiting for that child (like the Electron app). The child's pid goes
// to the file named in the request params so the test can look for it.
// The child is still busy at the cancel's SIGTERM and takes `linger_s` to exit from the next one, which only the daemon
// sends, after it found the child left behind. With one signal a short `linger_s` could end before a busy daemon looked.
// Without that second signal (a failing run) the child gives up after about a minute, so it is not left behind for good.
import { renameSync, writeFileSync } from "node:fs";

const request = JSON.parse(
	(await new Response(Bun.stdin.stream()).text()).trim(),
) as { params: { pid_file: string; linger_s: number } };
const child = Bun.spawn(
	[
		"bash",
		"-c",
		`terms=0; waits=0; trap 'terms=$((terms + 1))' TERM; echo ready; while [ "$terms" -lt 2 ] && [ "$waits" -lt 1200 ]; do sleep 0.05; waits=$((waits + 1)); done; sleep "$1"`,
		"lingering-child",
		String(request.params.linger_s),
	],
	{ stdin: "ignore", stdout: "pipe", stderr: "ignore" },
);
process.on("SIGTERM", () => {
	process.stdout.write(
		`${JSON.stringify({ event: "error", message: "cancelled" })}\n`,
	);
	process.exit(143);
});
// Publish only after the child's signal handler and the worker's handler are both installed.
const output = child.stdout.getReader();
const ready = await output.read();
output.releaseLock();
if (new TextDecoder().decode(ready.value).trim() !== "ready")
	throw new Error("child did not start");
const pending = `${request.params.pid_file}.tmp`;
writeFileSync(pending, String(child.pid));
renameSync(pending, request.params.pid_file);
process.stdout.write(
	`${JSON.stringify({ event: "progress", fraction: 0.5, message: "child started" })}\n`,
);
await Bun.sleep(60_000);
