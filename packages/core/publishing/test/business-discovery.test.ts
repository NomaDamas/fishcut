// Instagram Business Discovery through the stored connection (#1650, glossary 팔로우 계정), against the fake platform
// server: the one call and its fields, the token that stays inside, the Graph refusals told apart by code, and no call at
// all for a bad name or a missing connection. No real service.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryVault, Publisher } from "../index.ts";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "./fake-platform-server.ts";

const dirs: string[] = [];
let fake: FakeServer;
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(() => fake?.stop());

/** A vault that counts the keychain looks: every `has` is one `security` process on a Mac. */
class CountingVault extends MemoryVault {
	looks = 0;
	override has = (account: string) => {
		this.looks++;
		return this.items.has(account);
	};
}

function setup(
	modes: Parameters<typeof startFakePlatforms>[0] = {},
	vault: MemoryVault = new MemoryVault(),
) {
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-discovery-"));
	dirs.push(dir);
	const env = {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_INSTAGRAM: fake.url,
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
		FISHCUT_INSTAGRAM_APP_ID: "123456789",
		FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
		FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
	} as NodeJS.ProcessEnv;
	return new Publisher({
		dir: join(dir, "publishing"),
		vault,
		env,
		wait: async () => {},
	});
}
async function connectInstagram(p: Publisher) {
	const c = await p.startConnect("instagram");
	const state = new URL(c.authorizeUrl).searchParams.get("state");
	await p.completeInstagram(
		c.id,
		`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
	);
}

describe("Publisher.businessDiscovery", () => {
	test("without a connected Instagram channel nothing is sent", async () => {
		const p = setup();
		expect(p.instagramChannel()).toBeUndefined();
		await expect(p.businessDiscovery("someone")).rejects.toMatchObject({
			code: "not_connected",
		});
		expect(fake.state.igDiscovery).toHaveLength(0);
	});

	test("the keychain is only looked at for Instagram channels: with none saved it is not touched", async () => {
		const vault = new CountingVault();
		const p = setup({}, vault);
		for (const platform of ["youtube", "tiktok"] as const)
			p.store.saveChannel({
				id: `c-${platform}`,
				platform,
				name: platform,
				createdAt: "2026-11-24T00:00:00.000Z",
			});
		expect(p.instagramChannel()).toBeUndefined();
		expect(vault.looks).toBe(0);
		await connectInstagram(p);
		vault.looks = 0;
		expect(p.instagramChannel()?.connected).toBe(true);
		expect(vault.looks).toBe(1);
	});

	test("one GET on the connected account with the Page token and the fixed field list", async () => {
		const p = setup();
		await connectInstagram(p);
		const answer = await p.businessDiscovery("Fixture_Channel");
		expect(fake.state.igDiscovery).toHaveLength(1);
		const call = fake.state.igDiscovery[0];
		expect(call?.bearer).toBe(`Bearer ${CANARY.igPage}`);
		expect(call?.fields).toBe(
			"business_discovery.username(Fixture_Channel){username,name,media_count,media.limit(25){id,permalink,media_type,media_product_type,caption,timestamp,like_count,comments_count,view_count}}",
		);
		// no thumbnail is asked for: none is stored
		expect(call?.fields).not.toContain("thumbnail_url");
		expect((answer.business_discovery as { username: string }).username).toBe(
			"Fixture_Channel",
		);
		expect(JSON.stringify(answer)).not.toContain(CANARY.igPage);
	});

	test("a name that is not an Instagram username is refused before any call", async () => {
		const p = setup();
		await connectInstagram(p);
		for (const bad of [
			"a){id}",
			"two words",
			"",
			"x".repeat(31),
			"a,b",
			"name\n",
		])
			await expect(p.businessDiscovery(bad)).rejects.toMatchObject({
				code: "bad_params",
			});
		expect(fake.state.igDiscovery).toHaveLength(0);
	});

	test.each([
		["permission", "scope_missing"],
		["not_professional", "not_professional"],
		["rate", "rate_limited"],
		["token", "token_rejected"],
		["other", "refused"],
	] as const)(
		"Graph refusal %s is told as %s, with no token in the words",
		async (mode, code) => {
			const p = setup({ igDiscovery: mode });
			await connectInstagram(p);
			const error = await p.businessDiscovery("someone").catch((e) => e);
			expect(error.code).toBe(code);
			expect(error.message).not.toContain(CANARY.igPage);
			expect(error.message).not.toContain("echo");
			expect(error.message).toContain("Instagram");
			if (code === "refused") expect(error.message).toContain("Graph code 1");
		},
	);

	test("an unreachable service is a network failure", async () => {
		const p = setup();
		await connectInstagram(p);
		fake.stop();
		await expect(p.businessDiscovery("someone")).rejects.toMatchObject({
			code: "network",
		});
	});
});
