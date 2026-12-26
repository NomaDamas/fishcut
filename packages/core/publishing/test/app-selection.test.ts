import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILT_IN_APPS_FILE, builtInAppsFromEnv, readApp } from "../apps.ts";

// e96d00f75: a built-in YouTube Desktop client needs both fields. A new connection prefers the person's
// app, while a saved connection selecting a specific source can only receive that source's client.
test("YouTube resolves new and pinned app clients across all combinations of configured fields", () => {
	const root = mkdtempSync(join(tmpdir(), "fc-app-selection-"));
	try {
		const bundledId = "1111-fixture.apps.googleusercontent.com";
		const ownId = "2222-fixture.apps.googleusercontent.com";
		for (let mask = 0; mask < 8; mask++) {
			const hasId = Boolean(mask & 1),
				hasSecret = Boolean(mask & 2),
				own = Boolean(mask & 4);
			const values = {
				...(hasId ? { clientId: bundledId } : {}),
				...(hasSecret ? { clientSecret: "fixture-only" } : {}),
			};
			const built = hasId && hasSecret;
			const { apps } = builtInAppsFromEnv({
				...(hasId ? { FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID: bundledId } : {}),
				...(hasSecret
					? { FISHCUT_BUILT_IN_YOUTUBE_CLIENT_SECRET: "fixture-only" }
					: {}),
			});
			expect(apps.youtube).toEqual(built ? values : undefined);
			writeFileSync(
				join(root, BUILT_IN_APPS_FILE),
				JSON.stringify({ youtube: values }),
			);
			const options = {
				root,
				env: own ? { FISHCUT_YOUTUBE_CLIENT_ID: ownId } : {},
				keys: () => undefined,
			};
			expect(readApp("youtube", root, options)?.settings.clientId).toBe(
				own ? ownId : built ? bundledId : undefined,
			);
			expect(
				readApp("youtube", root, { ...options, source: "built-in" })?.settings
					.clientId,
			).toBe(built ? bundledId : undefined);
			expect(
				readApp("youtube", root, { ...options, source: "own" })?.settings
					.clientId,
			).toBe(own ? ownId : undefined);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
