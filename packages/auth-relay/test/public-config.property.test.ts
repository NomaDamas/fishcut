import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import oauth from "../../core/publishing/oauth.json" with { type: "json" };

// c398df7c1: the app and relay read the Graph version from one public configuration;
// the app's Direct Post scope list extends its base list using that same configuration.
test("the app and relay follow edits to the shared public publishing configuration", async () => {
	const root = mkdtempSync(join(tmpdir(), "fishcut-public-config."));
	const publishing = resolve(import.meta.dir, "../../core/publishing");
	const configPath = join(publishing, "oauth.json");
	try {
		for (const count of [1, 3]) {
			for (const extraCount of [0, 2]) {
				const config = {
					...oauth,
					metaGraphVersion: `v${30 + count}.${extraCount}`,
					tiktokScopes: Array.from({ length: count }, (_, i) => `base.${i}`),
					tiktokDirectPostScopes: Array.from(
						{ length: extraCount },
						(_, i) => `extra.${i}`,
					),
				};
				const outdir = join(root, `${count}-${extraCount}`);
				const build = await Bun.build({
					entrypoints: [
						join(publishing, "endpoints.ts"),
						join(publishing, "tiktok.ts"),
						resolve(import.meta.dir, "../src/relay.ts"),
					],
					target: "bun",
					outdir,
					naming: "[name].mjs",
					plugins: [
						{
							name: "fixture-public-config",
							setup(builder) {
								builder.onLoad({ filter: /oauth\.json$/ }, ({ path }) => {
									if (path === configPath)
										return { contents: JSON.stringify(config), loader: "json" };
								});
							},
						},
					],
				});
				expect(build.success, build.logs.map(String).join("\n")).toBe(true);
				const app = await import(join(outdir, "endpoints.mjs"));
				const relay = await import(join(outdir, "relay.mjs"));
				const tiktok = await import(join(outdir, "tiktok.mjs"));
				const endpoints = app.endpoints("instagram", {});
				expect(endpoints.api).toBe(
					`https://graph.facebook.com/${config.metaGraphVersion}`,
				);
				expect(endpoints.upload).toBe(
					`https://rupload.facebook.com/ig-api-upload/${config.metaGraphVersion}`,
				);
				expect(relay.GRAPH_VERSION).toBe(config.metaGraphVersion);
				expect(tiktok.TIKTOK_SCOPES).toEqual(config.tiktokScopes);
				expect(tiktok.TIKTOK_DIRECT_SCOPES).toEqual([
					...config.tiktokScopes,
					...config.tiktokDirectPostScopes,
				]);
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
