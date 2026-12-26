import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Channel,
	MemoryVault,
	Publisher,
	saveCredentials,
} from "../index.ts";
import { CANARY, startFakePlatforms } from "./fake-platform-server.ts";

// 61d97342d (#1548): a late profile response preserves intervening edits and cannot recreate a channel the person removed.
test.each([0, 1, 2, 3, 4, 5, 6, 7])(
	"profile completion agrees with current channel state after intervening edits (mask %i)",
	async (mask) => {
		const root = mkdtempSync(join(tmpdir(), "fishcut-profile-edits-"));
		const fake = startFakePlatforms({});
		const entered = Promise.withResolvers<void>(),
			resume = Promise.withResolvers<void>();
		try {
			const vault = new MemoryVault();
			const forward = (async (
				input: string | URL | Request,
				init?: RequestInit,
			) => {
				const url = new URL(
					input instanceof Request ? input.url : String(input),
				);
				if (url.pathname === "/youtube/v3/channels") {
					entered.resolve();
					await resume.promise;
				}
				return fetch(input, init);
			}) as typeof fetch;
			const publisher = new Publisher({
				dir: root,
				vault,
				fetch: forward,
				env: {
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_API_BASE_YOUTUBE: fake.url,
					FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
					FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
				},
			});
			const initial = {
				id: "editor",
				name: "Before",
				platform: "youtube",
				account: { id: "UCfakechannel0001", title: "Demo" },
				createdAt: "2026-01-01T00:00:00Z",
				connectedAt: "2026-01-02T00:00:00Z",
			} satisfies Channel;
			publisher.store.saveChannel(initial);
			saveCredentials(vault, initial.id, {
				platform: "youtube",
				app: "own",
				channelId: initial.account.id,
				refreshToken: CANARY.ytRefresh,
			});
			fake.state.ytDescription = "Updated platform description";
			const read = publisher.refreshProfile(initial.id);
			await Promise.race([
				entered.promise,
				read.then(() => {
					throw Error("profile request did not reach the platform");
				}),
			]);
			const edited = {
				...initial,
				...(mask & 1 ? { name: "Renamed concurrently" } : {}),
				...(mask & 2
					? { defaults: { description: "Local post footer", tags: ["tag"] } }
					: {}),
			};
			publisher.store.saveChannel(edited);
			if (mask & 4) publisher.store.removeChannel(initial.id);
			resume.resolve();
			if (mask & 4) {
				await expect(read).rejects.toMatchObject({ code: "not_connected" });
				expect(publisher.store.channel(initial.id)).toBeUndefined();
				return;
			}
			const returned = await read;
			expect(returned.profile?.description).toBe(fake.state.ytDescription);
			expect(returned.name).toBe(edited.name);
			expect(returned.defaults).toEqual(edited.defaults);
			expect(publisher.store.channel(initial.id)).toEqual({
				...edited,
				profile: returned.profile,
			});
		} finally {
			resume.resolve();
			fake.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
);
