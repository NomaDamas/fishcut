import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, cli, tempDir } from "./helpers.ts";

// fdaa281de: a scheduled upload returns the CLI's staging receipt with the
// daemon's schedule, including when equal bytes already occupy the chosen name.
test("scheduling preserves the receipt for each generated destination and repeat", async () => {
	const root = realpathSync(tempDir("fc-schedule-receipt."));
	const project = join(root, "project");
	const publishDir = join(root, "publish");
	mkdirSync(project);
	mkdirSync(publishDir);
	const at = new Date(Date.now() + 3_600_000).toISOString();
	const server = Bun.serve({
		unix: join(root, "daemon.sock"),
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/health") return Response.json({ ok: true });
			if (request.method === "POST" && path === "/api/projects/open")
				return Response.json({
					ok: true,
					project: {
						id: "test",
						path: project,
						output_path: join(root, "renders"),
						publish_dir: publishDir,
					},
				});
			if (
				request.method === "POST" &&
				path === "/api/projects/test/publishing/schedules"
			) {
				const body = (await request.json()) as { at: string; params: unknown };
				return Response.json({
					ok: true,
					schedule: {
						id: "schedule-test",
						title: "Fixture",
						platform: "youtube",
						...body,
					},
				});
			}
			return new Response(null, { status: 404 });
		},
	});
	try {
		const schedule = (source: string) =>
			cli(root, [
				"--no-start",
				"--project",
				project,
				"publish",
				"upload",
				"--skip-stage-check",
				"channel",
				"--approve",
				"a".repeat(64),
				"--file",
				source,
				"--at",
				at,
				"--json",
			]);
		for (const occupied of [0, 1, 3]) {
			const stem = `편집본 ${occupied}`;
			const nameAt = (index: number) =>
				index === 1 ? `${stem}.mp4` : `${stem}-${index}.mp4`;
			const source = join(root, nameAt(1));
			const bytes = Buffer.from(`source bytes ${occupied}`);
			writeFileSync(source, bytes);
			for (let i = 1; i <= occupied; i++)
				writeFileSync(join(publishDir, nameAt(i)), `unrelated bytes ${i}`);
			const chosenName = nameAt(occupied + 1);
			const destination = join(publishDir, chosenName);
			for (const reused of [false, true]) {
				const result = await schedule(source);
				expect(result.code, result.stderr || result.stdout).toBe(0);
				expect(result.json.schedule).toMatchObject({
					id: "schedule-test",
					at,
					params: { result_file: { folder: "publish", name: chosenName } },
				});
				expect(result.json.imported).toEqual({
					from: source,
					to: destination,
					faststart: false,
					reused,
				});
				expect(readFileSync(destination)).toEqual(bytes);
			}
			const existing = await schedule(destination);
			expect(existing.code, existing.stderr || existing.stdout).toBe(0);
			expect(existing.json).not.toHaveProperty("imported");
			expect(existing.json.schedule.params.result_file).toEqual({
				folder: "publish",
				name: chosenName,
			});
			for (let i = 1; i <= occupied; i++)
				expect(readFileSync(join(publishDir, nameAt(i)), "utf8")).toBe(
					`unrelated bytes ${i}`,
				);
		}
	} finally {
		await server.stop(true);
		cleanup(root);
	}
});
