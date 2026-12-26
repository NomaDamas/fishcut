import { expect, test } from "bun:test";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { GiphyProduction } from "../src/giphy-production.ts";
import { ProjectRegistry } from "../src/projects.ts";

test("production receipts only import in their project and preserve source through commands", async () => {
	const root = mkdtempSync("/tmp/fishcut-giphy-test.");
	const registry = new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
	);
	let downloads = 0;
	let throttled = false;
	let changedSource = false;
	const fake = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			const target = new URL(request.url);
			if (target.pathname === "/asset.mp4") {
				downloads++;
				return new Response(Bun.file(join(root, "fixture.mp4")));
			}
			if (target.pathname !== "/v1/gifs/search")
				return new Response(null, { status: 404 });
			if (throttled) return new Response("fixture secret", { status: 429 });
			expect(target.searchParams.get("q")).toBe("happy");
			expect(target.searchParams.get("limit")).toBe("3");
			return Response.json({
				data: [
					{
						id: "fixture",
						title: changedSource ? "Updated title" : "Happy fixture",
						username: changedSource ? "updated_author" : "fixture_author",
						url: changedSource
							? "https://giphy.com/gifs/updated-fixture"
							: "https://giphy.com/gifs/fixture?tracking=secret",
						images: { original: { mp4: new URL("/asset.mp4", target) } },
					},
					{
						id: "offsite",
						images: {
							original: { mp4: "https://media.giphy.com/offsite.mp4" },
						},
					},
				],
			});
		},
	});
	try {
		const clip = Bun.spawnSync([
			FFMPEG,
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=red:s=32x32:r=30",
			"-t",
			"0.3",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			join(root, "fixture.mp4"),
		]);
		expect(clip.exitCode).toBe(0);
		const { project } = registry.open(join(root, "a"), { create: true });
		const other = registry.open(join(root, "b"), { create: true }).project;
		const env = {
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_API_BASE_GIPHY: fake.url.origin,
		};
		const service = new GiphyProduction({
			dataDir: root,
			env,
			key: () => "fixture-secret",
		});
		const { candidates } = await service.search(project, "happy");
		expect(candidates).toEqual([
			{
				id: "fixture",
				title: "Happy fixture",
				author: "fixture_author",
				source_url: "https://giphy.com/gifs/fixture",
			},
		]);
		await expect(service.import(other, "fixture")).rejects.toMatchObject({
			body: { code: "giphy_candidate_missing" },
		});
		await expect(service.import(project, "offsite")).rejects.toMatchObject({
			body: { code: "giphy_candidate_missing" },
		});
		await expect(
			service.import(project, "fixture", 99_999),
		).rejects.toMatchObject({ body: { code: "bad_params" } });
		expect(downloads).toBe(0);

		await service.search(other, "happy");
		symlinkSync(root, join(other.dir, "media"));
		await expect(service.import(other, "fixture")).rejects.toMatchObject({
			body: { code: "bad_destination" },
		});
		const canceled = new AbortController();
		canceled.abort();
		await expect(
			service.import(project, "fixture", undefined, canceled.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(downloads).toBe(0);

		const first = service.import(project, "fixture");
		await expect(service.import(project, "fixture")).rejects.toMatchObject({
			body: { code: "giphy_import_running" },
		});
		const imported = await first;
		expect(downloads).toBe(1);
		expect(imported.duration_us).toBe(3_000_000);
		expect(imported.source).toMatchObject({
			provider: "giphy",
			rights_status: "unverified",
		});
		const saved = JSON.parse(readFileSync(project.documentPath, "utf8"));
		expect(saved.assets[0]).toMatchObject({
			id: imported.asset_id,
			provenance: { provider: "giphy", params: imported.source },
		});
		changedSource = true;
		expect(
			(await service.search(project, "happy")).candidates[0],
		).toMatchObject({
			title: "Updated title",
			author: "updated_author",
			source_url: "https://giphy.com/gifs/updated-fixture",
		});
		expect(await service.import(project, "fixture")).toEqual(imported);
		expect(downloads).toBe(1);

		const asset = project.doc.assets.find((a) => a.id === imported.asset_id);
		if (!asset?.source) throw new Error("missing fixture asset");
		const path = join(project.dir, asset.source.path);
		const edited = readFileSync(path);
		edited.writeUInt8(edited.readUInt8(0) ^ 1, 0);
		writeFileSync(path, edited);
		await expect(service.import(project, "fixture")).rejects.toMatchObject({
			body: {
				code: "giphy_import_changed",
				message: expect.stringContaining(
					"(its file has other content than the record says)",
				),
			},
		});
		expect(readFileSync(path)).toEqual(edited);
		expect(project.doc.assets).toEqual([asset]);
		expect(downloads).toBe(1);
		expect(project.undo()).toHaveLength(1);
		expect(project.doc.assets).toEqual([]);

		throttled = true;
		await expect(service.search(project, "happy")).rejects.toMatchObject({
			body: { code: "rate_limited", message: "GIPHY request limit reached" },
		});
		await expect(
			new GiphyProduction({ dataDir: root, env, key: () => undefined }).search(
				project,
				"happy",
			),
		).rejects.toMatchObject({ body: { code: "key_missing" } });
	} finally {
		registry.closeAll();
		fake.stop(true);
		rmSync(root, { recursive: true, force: true });
	}
});
