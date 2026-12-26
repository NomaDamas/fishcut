// A publishing worker has delegated a write to a child. The test releases the write
// after canceling, and can observe whether the daemon interrupted it halfway through.
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv[2] === "write") {
	const dir = process.argv[3] as string;
	// renamed into place: the test reads the pid as soon as the file exists, and must not find it still empty
	writeFileSync(join(dir, "ready.tmp"), String(process.pid));
	renameSync(join(dir, "ready.tmp"), join(dir, "ready"));
	// a failed test removes the folder without releasing: stop then, so this is not left behind
	while (existsSync(dir) && !existsSync(join(dir, "release")))
		await Bun.sleep(5);
	writeFileSync(join(dir, "completed"), "done");
} else {
	const { data_dir } = JSON.parse(
		await new Response(Bun.stdin.stream()).text(),
	);
	const child = Bun.spawn(
		[process.execPath, import.meta.path, "write", data_dir],
		{
			stdin: "ignore",
			stdout: "ignore",
			stderr: "ignore",
		},
	);
	process.on("SIGTERM", () => {
		// Tell the test when the daemon has signaled this worker.
		writeFileSync(join(data_dir, "cancel-received"), "");
	});
	await child.exited;
	console.log(JSON.stringify({ event: "error", message: "cancelled" }));
}
