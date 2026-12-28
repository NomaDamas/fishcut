// Media I/O bench (#499): how many times and how many bytes the current daemon hashes and probes a source file per
// operation. Runs a throwaway daemon (own data dir under /tmp, never ~/.fishcut) on a small fixture set and
// prints one table of counters and timings.
//   bun scripts/proof/bench/media-io/bench.ts [--out report.json]
// Counters come from `mediaIo` in apps/server/src/media-cache.ts (hash calls and bytes, guard checks, ffprobe
// spawns). Export is not in the table: its renderer reads the sources in a worker process and the code path has
// no hash or probe of a source (checked below by reading the files), so there is nothing the counters could see.
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Daemon } from "../../../../apps/server/src/daemon.ts";
import {
	mediaIo,
	resetMediaIo,
} from "../../../../apps/server/src/media-cache.ts";
import { FFMPEG } from "../../../../packages/core/ffmpeg/index.ts";

const REPO = resolve(import.meta.dir, "../../../..");
const CLIP = join(REPO, "scripts/proof/bench/compositor/fixtures/clip-a.mp4");
const { values } = parseArgs({ options: { out: { type: "string" } } });

const root = mkdtempSync(join("/tmp", "fc-mediaio-bench."));
const fixtures = join(root, "fixtures");
mkdirSync(fixtures);

function ffmpeg(name: string, args: string[]): string {
	const out = join(fixtures, name);
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${name}: ${r.stderr}`);
	return out;
}

const set: { name: string; file: string; sounds: boolean }[] = [
	{ name: "clip-a.mp4", file: CLIP, sounds: false },
	{
		name: "still.png",
		file: ffmpeg("still.png", [
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=640x360",
			"-frames:v",
			"1",
		]),
		sounds: false,
	},
	{
		name: "tone.wav",
		file: ffmpeg("tone.wav", ["-f", "lavfi", "-i", "sine=f=440:d=20"]),
		sounds: true,
	},
	{
		name: "big.mp4",
		file: ffmpeg("big.mp4", [
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=1280x720:r=30:d=20",
			"-f",
			"lavfi",
			"-i",
			"sine=f=330:d=20",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-crf",
			"12",
			"-shortest",
		]),
		sounds: true,
	},
];

const daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "bench" });
daemon.start();
const call = async (path: string, init: RequestInit = {}) =>
	fetch(`http://localhost${path}`, {
		...init,
		unix: daemon.socketPath,
	} as RequestInit);

interface Row {
	fixture: string;
	bytes: number;
	operation: string;
	hash_calls: number;
	hash_bytes: number;
	guard_checks: number;
	probe_spawns: number;
	ms: number;
}
const rows: Row[] = [];

async function measure(
	fixture: string,
	bytes: number,
	operation: string,
	work: () => Promise<unknown>,
) {
	resetMediaIo();
	const t0 = performance.now();
	await work();
	const ms = performance.now() - t0;
	rows.push({
		fixture,
		bytes,
		operation,
		hash_calls: mediaIo.hash_calls,
		hash_bytes: mediaIo.hash_bytes,
		guard_checks: mediaIo.guard_checks ?? 0,
		probe_spawns: mediaIo.probe_spawns,
		ms: Math.round(ms * 10) / 10,
	});
}

try {
	const projectDir = join(root, "proj");
	const open = () =>
		call("/api/projects/open", {
			method: "POST",
			body: JSON.stringify({
				path: projectDir,
				create: true,
				name: "media io",
			}),
		}).then((r) => r.json() as Promise<{ project: { id: string } }>);
	const projectId = (await open()).project.id;
	const p = (rest: string) => `/api/projects/${projectId}${rest}`;
	const upload = async (name: string, file: string) => {
		const r = await call(p(`/import?name=${encodeURIComponent(name)}`), {
			method: "POST",
			body: readFileSync(file),
			headers: { "content-type": "application/octet-stream" },
		});
		return (await r.json()) as {
			ok?: boolean;
			path: string;
			kind: string;
			asset: { source: { sha256: string; bytes: number } };
		};
	};

	for (const f of set) {
		const bytes = statSync(f.file).size;
		let imported: Awaited<ReturnType<typeof upload>> | undefined;
		await measure(f.name, bytes, "import (new file)", async () => {
			imported = await upload(f.name, f.file);
		});
		await measure(f.name, bytes, "import (same bytes again)", async () => {
			await upload(f.name, f.file);
		});
		await measure(f.name, bytes, "open (project reopened)", async () => {
			await open();
		});
		if (!f.sounds || !imported) continue;
		const add = await call(p("/apply"), {
			method: "POST",
			body: JSON.stringify({
				commands: [
					{
						type: "track.add",
						params: {
							id: `t-${f.name}`,
							type: imported.kind === "audio" ? "audio" : "visual",
						},
					},
					{
						type: "segment.add",
						params: {
							track_id: `t-${f.name}`,
							id: `s-${f.name}`,
							asset: { id: `a-${f.name}`, ...imported.asset, name: f.name },
							at_us: 0,
							duration_us: 1_000_000,
							source: { in_us: 0, out_us: 1_000_000 },
						},
					},
				],
			}),
		});
		if (add.status !== 200)
			throw new Error(`apply ${f.name}: ${await add.text()}`);
		const peaks = () =>
			call(p(`/media/a-${f.name}/peaks?wait=10000`)).then((r) => r.json());
		await measure(f.name, bytes, "open (peaks, cold cache)", peaks);
		await measure(f.name, bytes, "open (peaks, warm cache)", peaks);
		const file = join(projectDir, imported.path);
		const keep = join(root, `keep-${f.name}`);
		copyFileSync(file, keep);
		truncateSync(file, Math.floor(bytes / 2));
		await measure(f.name, bytes, "open (peaks, file truncated)", peaks);
		copyFileSync(keep, file);
	}

	const exportSources = ["sources.ts", "export.ts", "export-job.ts"]
		.map((n) => readFileSync(join(REPO, "apps/server/src/export", n), "utf8"))
		.join("\n");
	const exportHashes = (
		exportSources.match(/hashFile|CryptoHasher|ffprobe\(/g) ?? []
	).length;

	const cols = [
		"fixture",
		"bytes",
		"operation",
		"hash_calls",
		"hash_bytes",
		"guard_checks",
		"probe_spawns",
		"ms",
	] as const;
	console.log(cols.join("\t"));
	for (const r of rows) console.log(cols.map((c) => r[c]).join("\t"));
	console.log(
		`export: ${exportHashes} source hash or probe call sites in export/{sources,export,export-job}.ts`,
	);
	if (values.out)
		writeFileSync(
			values.out,
			`${JSON.stringify({ rows, export_hash_sites: exportHashes }, null, 2)}\n`,
		);
} finally {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
}
