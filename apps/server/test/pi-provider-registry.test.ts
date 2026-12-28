import { expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	parsePiProviderRegistration,
	removePiProviderApiKey,
	removePiProviderConfig,
	restorePiAuth,
	restorePiProviderConfig,
	setPiProviderApiKey,
	updatePiProviderConfig,
} from "../src/pi-provider-registry.ts";

const tempConfig = (bytes: string) => {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-pi-provider-"));
	const path = join(dir, "models.json");
	writeFileSync(path, bytes);
	return { dir, path };
};

test("provider registration normalizes Fishcut fields and rejects unsafe IDs", () => {
	expect(
		parsePiProviderRegistration({
			id: "local-gateway",
			name: "Local Gateway",
			base_url: "https://api.example.com/v1",
			api: "openai-completions",
			auth_header: true,
			api_key: "secret-value",
			models: [
				{
					id: "qwen-mini",
					context_window: 32000,
					max_tokens: 4096,
					prompt_cache: { short: 300 },
				},
			],
		}),
	).toEqual({
		id: "local-gateway",
		name: "Local Gateway",
		baseUrl: "https://api.example.com/v1",
		api: "openai-completions",
		authHeader: true,
		apiKey: "secret-value",
		clearApiKey: false,
		models: [
			{
				id: "qwen-mini",
				contextWindow: 32000,
				maxTokens: 4096,
				promptCache: { short: 300 },
			},
		],
	});
	expect(() => parsePiProviderRegistration({ id: "../secrets" })).toThrow();
});

test("models.json mutation preserves other providers and never writes api_key", () => {
	const fixture = tempConfig(`{
	  // Pi accepts JSONC and unrelated providers must survive a Fishcut edit.
	  "providers": {
	    "keep": { "name": "Keep", "apiKey": "$KEEP_KEY" }
	  }
}`);
	try {
		const registration = parsePiProviderRegistration({
			id: "local-gateway",
			name: "Local Gateway",
			api_key: "secret-value",
			models: [{ id: "qwen-mini" }],
		});
		const mutation = updatePiProviderConfig(registration, fixture.path);
		const parsed = JSON.parse(readFileSync(fixture.path, "utf8"));
		expect(parsed.providers.keep).toEqual({
			name: "Keep",
			apiKey: "$KEEP_KEY",
		});
		expect(parsed.providers["local-gateway"]).toEqual({
			name: "Local Gateway",
			models: [{ id: "qwen-mini" }],
		});
		expect(readFileSync(fixture.path, "utf8")).not.toContain("secret-value");
		restorePiProviderConfig(mutation);
		expect(readFileSync(fixture.path, "utf8")).toContain('"keep"');
		expect(readFileSync(fixture.path, "utf8")).not.toContain("local-gateway");
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("a models.json that Pi reads can be changed here too", () => {
	const fixture = tempConfig(
		`\uFEFF{"providers": {
  "keep": {"name": "a,] // b", "models": [{"id": "m"},]}, // mine
  "openai": {"baseUrl": "https://proxy.example.com/v1",},
},}`,
	);
	try {
		removePiProviderConfig("openai", fixture.path);
		expect(JSON.parse(readFileSync(fixture.path, "utf8"))).toEqual({
			providers: { keep: { name: "a,] // b", models: [{ id: "m" }] } },
		});
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("a key alone changes models.json only where the key was in it", () => {
	// written by hand: a comment and an indent of its own, which a rewrite would lose
	const file = (entry?: string) => `{
  // mine
  "providers": {"keep": {"apiKey": "$KEEP_KEY"}${entry === undefined ? "" : `,\n     "anthropic": ${entry}`} }
}`;
	const SAME = "the same bytes";
	const GONE = "no entry";
	for (const [entry, after] of [
		[undefined, SAME],
		['{"headers": {"x-team": "a"}}', SAME],
		// what an earlier version left, and Pi reports
		["{}", GONE],
		['{"apiKey": "$OLD"}', GONE],
		// Pi takes no entry that says a name and an API only
		['{"name": "Mine", "api": "anthropic-messages", "apiKey": "$OLD"}', GONE],
		[
			'{"headers": {"x-team": "a"}, "apiKey": "$OLD"}',
			{ headers: { "x-team": "a" } },
		],
	] as const)
		for (const key of [{ api_key: "typed" }, { clear_api_key: true }]) {
			const fixture = tempConfig(file(entry));
			const mutation = updatePiProviderConfig(
				parsePiProviderRegistration({ id: "anthropic", ...key }),
				fixture.path,
			);
			const bytes = readFileSync(fixture.path, "utf8");
			expect(mutation.changed, entry).toBe(after !== SAME);
			if (after === SAME) expect(bytes).toBe(file(entry));
			else
				expect(JSON.parse(bytes).providers).toEqual({
					keep: { apiKey: "$KEEP_KEY" },
					...(after === GONE ? {} : { anthropic: after }),
				});
			restorePiProviderConfig(mutation);
			expect(readFileSync(fixture.path, "utf8")).toBe(file(entry));
			rmSync(fixture.path);
			// without the file there is nothing to write either
			updatePiProviderConfig(
				parsePiProviderRegistration({ id: "anthropic", ...key }),
				fixture.path,
			);
			expect(existsSync(fixture.path)).toBe(false);
			rmSync(fixture.dir, { recursive: true, force: true });
		}
});

test("provider removal can be restored after runtime validation fails", () => {
	const fixture = tempConfig(
		JSON.stringify({ providers: { remove: { name: "Remove" }, keep: {} } }),
	);
	try {
		const mutation = removePiProviderConfig("remove", fixture.path);
		expect(
			JSON.parse(readFileSync(fixture.path, "utf8")).providers.remove,
		).toBeUndefined();
		restorePiProviderConfig(mutation);
		expect(
			JSON.parse(readFileSync(fixture.path, "utf8")).providers.remove,
		).toEqual({ name: "Remove" });
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("API keys use Pi auth.json and remain available after a new host loads the same directory", () => {
	const fixture = tempConfig("{}");
	const authPath = join(fixture.dir, "auth.json");
	try {
		const saved = setPiProviderApiKey(
			"local-gateway",
			"secret-value",
			authPath,
		);
		expect(readFileSync(authPath, "utf8")).toContain('"local-gateway"');
		expect(readFileSync(authPath, "utf8")).toContain("secret-value");
		const removed = removePiProviderApiKey("local-gateway", authPath);
		expect(
			JSON.parse(readFileSync(authPath, "utf8"))["local-gateway"],
		).toBeUndefined();
		restorePiAuth(removed);
		expect(
			JSON.parse(readFileSync(authPath, "utf8"))["local-gateway"].key,
		).toBe("secret-value");
		restorePiAuth(saved);
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});
