// Real yt-dlp smoke for reference download (#904): one short CC BY 4.0 video from Wikimedia Commons goes through the
// real daemon and CLI, with no fake provider. Skipped unless FISHCUT_DOWNLOAD_SMOKE=1 (network, yt-dlp on PATH):
//   FISHCUT_DOWNLOAD_SMOKE=1 bun test apps/cli/test/reference-download-smoke.test.ts --timeout 300000
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const LINK =
	"https://upload.wikimedia.org/wikipedia/commons/a/a9/MiR-19b-Regulates-Ventricular-Action-Potential-Duration-in-Zebrafish-srep36033-s3.ogv";
const on = process.env.FISHCUT_DOWNLOAD_SMOKE === "1";
let root = "";
let daemon: RunningDaemon;

beforeAll(async () => {
	if (!on) return;
	root = tempDir("fc-dl-smoke.");
	daemon = await startDaemon(root, {});
});
afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

describe("real yt-dlp download", () => {
	test.skipIf(!on)(
		"a short CC BY 4.0 video becomes a reference with its facts",
		async () => {
			const project = join(root, "short");
			expect(
				(
					await cli(daemon.dataDir, [
						"--project",
						project,
						"create",
						project,
						"--name",
						"s",
						"--json",
					])
				).code,
			).toBe(0);
			const job = await cli(daemon.dataDir, [
				"--project",
				project,
				"reference",
				"download",
				LINK,
				"--wait",
				"--json",
			]);
			expect(job.code, job.stderr).toBe(0);
			const doc = JSON.parse(
				readFileSync(join(project, "document.json"), "utf8"),
			);
			const asset = doc.assets.find(
				(a: { kind: string }) => a.kind === "reference",
			);
			console.log("smoke props", JSON.stringify(asset.props));
			expect(asset.props.source_url).toContain("wikimedia");
			expect(asset.props.downloaded_with).toMatch(/^yt-dlp \d/);
			expect(asset.props.duration_us).toBeGreaterThan(1_000_000);
		},
	);
});
