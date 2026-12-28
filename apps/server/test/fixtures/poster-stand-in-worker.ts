// A stand-in poster worker for project-posters.test.ts (#1957): it answers a `poster.render` request without Electron so
// the poster lane's own rules (time limit, stale results, stop) can be tested with exact timing. The document's name
// says what to do: "hang" never answers, "slow:<ms>" writes a fake picture after <ms>, anything else writes it at once.
// The lane of the voice preset samples is tested with it too (#2290): there the voice's name says it.
// Its pid goes to `<data_dir>/started-<job id>` so the test can see which draws started and whether they are gone.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const request = JSON.parse(
	(await new Response(Bun.stdin.stream()).text()).trim(),
) as {
	job_id: string;
	data_dir: string;
	params: {
		doc?: { name: string };
		voice?: { name?: string };
		out: string;
	};
};
writeFileSync(
	join(request.data_dir, `started-${request.job_id}`),
	String(process.pid),
);
process.on("SIGTERM", () => {
	process.stdout.write(
		`${JSON.stringify({ event: "error", message: "cancelled" })}\n`,
	);
	process.exit(143);
});
const name = request.params.doc?.name ?? request.params.voice?.name ?? "";
if (name === "hang") await Bun.sleep(600_000);
if (name.startsWith("slow:")) await Bun.sleep(Number(name.slice(5)));
writeFileSync(request.params.out, "stand-in picture");
process.stdout.write(
	`${JSON.stringify({ event: "result", result: { blank: false, bytes: 16, render_ms: 0 } })}\n`,
);
