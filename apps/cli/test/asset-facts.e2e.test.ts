// A project written before the probe knew a phone clip's display rotation stores the coded size (320x180) for a clip
// that shows as 180x320. Opening it in the daemon brings the asset up to date with ONE system history entry
// (`asset.refresh_props`), and one undo brings the stored size back.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon | undefined;

function sh(args: string[]): void {
	const r = Bun.spawnSync(args);
	if (r.exitCode !== 0)
		throw new Error(`${args[0]} failed: ${r.stderr.toString().slice(-300)}`);
}

function phoneClip(file: string): void {
	const plain = `${file}.plain.mp4`;
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"testsrc=s=320x180:d=1:r=30",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		plain,
	]);
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-display_rotation",
		"-90",
		"-i",
		plain,
		"-c",
		"copy",
		file,
	]);
}

beforeAll(() => {
	root = tempDir("fc-facts.");
});
afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

describe("asset facts of an opened project", () => {
	test("a stale stored size is refreshed in one undoable system entry", async () => {
		const project = join(root, "old");
		daemon = await startDaemon(root);
		let dataDir = daemon.dataDir;
		const run = (args: string[]) =>
			cli(dataDir, ["--project", project, ...args]);
		expect(
			(await cli(dataDir, ["create", project, "--name", "old"])).code,
		).toBe(0);
		mkdirSync(join(project, "media"), { recursive: true });
		phoneClip(join(project, "media/phone.mp4"));
		await run([
			"apply",
			"--label",
			"clip",
			JSON.stringify([
				{
					type: "track.add",
					params: { id: "trk_v", type: "visual", layer: 0 },
				},
				{
					type: "segment.add",
					params: {
						track_id: "trk_v",
						id: "seg_v",
						at_us: 0,
						duration_us: 1_000_000,
						asset: {
							id: "asset_ph",
							kind: "placeholder",
							props: { for_kind: "video", label: "phone.mp4" },
							provenance: { provider: "import", recipe_hash: "1".repeat(64) },
						},
					},
				},
			]),
		]);
		const probed = await run([
			"job",
			"media.probe",
			"--wait",
			"--json",
			"--params",
			JSON.stringify({ placeholder_id: "asset_ph", path: "media/phone.mp4" }),
		]);
		expect(probed.code).toBe(0);
		await daemon.stop();
		daemon = undefined;

		// the project as an older build left it: the coded size, as if the probe had not read the matrix
		const file = join(project, "document.json");
		const doc = JSON.parse(readFileSync(file, "utf8"));
		const clip = doc.assets.find((a: { kind: string }) => a.kind === "video");
		expect(clip.props).toMatchObject({ width: 180, height: 320 });
		clip.props.width = 320;
		clip.props.height = 180;
		writeFileSync(file, `${JSON.stringify(doc, null, "\t")}\n`);

		daemon = await startDaemon(root);
		dataDir = daemon.dataDir;
		// No CLI open yet: startup itself reconciles the restored project.
		const restoredSize = () =>
			JSON.parse(readFileSync(file, "utf8")).assets.find(
				(a: { id: string }) => a.id === clip.id,
			).props;
		for (let i = 0; i < 100 && restoredSize().width !== 180; i++)
			await Bun.sleep(100);
		expect(restoredSize()).toMatchObject({ width: 180, height: 320 });
		let shown = await run(["show", "--json"]);
		expect(shown.json.project.undo).toHaveLength(1);
		expect(shown.json.project.undo[0]).toMatchObject({
			actor: "system",
			label: "미디어 정보 갱신",
		});
		const after = shown.json.doc.assets.find(
			(a: { kind: string }) => a.kind === "video",
		);
		expect(after.props).toMatchObject({ width: 180, height: 320 });

		// opening again changes nothing more
		await Bun.sleep(300);
		shown = await run(["show", "--json"]);
		expect(shown.json.project.undo).toHaveLength(1);

		expect((await run(["undo"])).code).toBe(0);
		const undone = await run(["show", "--json"]);
		const old = undone.json.doc.assets.find(
			(a: { kind: string }) => a.kind === "video",
		);
		expect(old.props).toMatchObject({ width: 320, height: 180 });
	}, 120_000);
});
