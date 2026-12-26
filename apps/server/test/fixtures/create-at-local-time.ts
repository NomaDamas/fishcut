// Run in the daemon's timezone, with a frozen clock independent of the parent test process.
import { setSystemTime } from "bun:test";
import { Daemon } from "../../src/daemon.ts";

const dataDir = process.env.FISHCUT_DATA_DIR;
if (!dataDir) throw new Error("fixture needs a temporary data directory");
const daemon = new Daemon({ dataDir });
daemon.start();
const created: [string, string][] = [];
try {
	for (const [i, iso] of process.argv.slice(2).entries()) {
		setSystemTime(new Date(iso));
		for (const name of [undefined, `Film-${i}`]) {
			const r = await fetch("http://localhost/api/projects/open", {
				unix: daemon.socketPath,
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name }),
			});
			if (!r.ok) throw new Error(await r.text());
			const { project } = (await r.json()) as {
				project: { name: string; path: string };
			};
			created.push([project.name, project.path]);
		}
	}
	console.log(JSON.stringify(created));
} finally {
	setSystemTime();
	await daemon.stop();
}
