// Discovery CLI uses the same isolated daemon endpoints; no generation/network service calls.

import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDefaultProviders } from "@fishcut/core/providers";
import { cleanup, cli, startDaemon, tempDir } from "./helpers.ts";

test("providers CLI lists, configures, refreshes and selects a local model without loading it", async () => {
	const root = tempDir("fc-discovery-cli.");
	const folder = join(root, "weights");
	mkdirSync(folder);
	writeFileSync(
		join(folder, "config.json"),
		JSON.stringify({
			model_type: "qwen3_tts",
			tts_model_type: "custom_voice",
			tts_model_size: "1b7",
			tokenizer_type: "qwen3_tts_tokenizer_12hz",
		}),
	);
	writeFileSync(join(folder, "tokenizer_config.json"), "{}");
	writeFileSync(
		join(folder, "model.safetensors"),
		"metadata fixture, never loaded",
	);
	const daemon = await startDaemon(root, {
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
	});
	try {
		const list = await cli(daemon.dataDir, ["providers", "list", "--json"]);
		expect(list.code).toBe(0);
		expect(list.json.providers.map((p: { id: string }) => p.id).sort()).toEqual(
			createDefaultProviders()
				.registry.list()
				.map((p) => p.id)
				.sort(),
		);
		const config = await cli(daemon.dataDir, [
			"providers",
			"config",
			"mlx-qwen3-tts",
			"--params",
			JSON.stringify({ model_paths: { "qwen3-tts-customvoice-1.7b": folder } }),
			"--json",
		]);
		expect(config.code).toBe(0);
		const refreshed = await cli(daemon.dataDir, [
			"providers",
			"refresh",
			"mlx-qwen3-tts",
			"--json",
		]);
		expect(refreshed.code).toBe(0);
		expect(
			refreshed.json.provider.models.find(
				(m: { id: string }) => m.id === "qwen3-tts-customvoice-1.7b",
			).availability,
		).toBe("installed");
		const selected = await cli(daemon.dataDir, [
			"providers",
			"select",
			"mlx-qwen3-tts",
			"--params",
			JSON.stringify({ id: "qwen3-tts-customvoice-1.7b" }),
			"--json",
		]);
		expect(selected.code).toBe(0);
		expect(selected.json.model.id).toStartWith("selected-");
		const models = await cli(daemon.dataDir, ["models", "--json"]);
		expect(
			models.json.models.some(
				(m: { id: string }) => m.id === selected.json.model.id,
			),
		).toBe(true);
	} finally {
		await daemon.stop();
		cleanup(root);
	}
});
