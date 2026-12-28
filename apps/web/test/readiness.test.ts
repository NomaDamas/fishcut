// Which providers the AI tools list and pick first (#1231): the pure rules of widgets/generation/lib/readiness.ts.
import { describe, expect, test } from "bun:test";
import type { DiscoveredModel } from "@fishcut/core/providers";
import {
	firstReadyProvider,
	listedProviders,
	providerReady,
	serversToProbe,
} from "../src/widgets/generation/lib/readiness.ts";

const model = (over: Partial<DiscoveredModel> = {}): DiscoveredModel => ({
	id: "m",
	provider_model_id: "m",
	label: "M",
	capability: "image_generation",
	languages: [],
	source: "catalog",
	supported: true,
	folder_configurable: false,
	availability: "unknown",
	reason: null,
	options: [],
	...over,
});
type Row = Parameters<typeof providerReady>[0];
const row = (over: Partial<Row> & { id: string }): Row => ({
	runs: "api",
	capabilities: ["image_generation", "video_generation"],
	connection: "unchecked",
	tools: "unknown",
	models: [model()],
	...over,
});
const cloud = row({ id: "openrouter", connection: "connected" });
const cloud2 = row({ id: "fal-video", connection: "connected" });
const noKey = row({ id: "fal-video", connection: "key_missing" });
const comfy = (over: Partial<Row> = {}) =>
	row({
		id: "comfyui",
		runs: "local",
		needs_server: true,
		tools: "available",
		connection: "unchecked",
		models: [model({ availability: "missing", folder_configurable: true })],
		...over,
	});
const IMG = "image_generation";

describe("provider readiness (#1231)", () => {
	test("an API provider is ready with a connection or a configured catalog model, not without a key", () => {
		expect(providerReady(cloud, IMG)).toBe(true);
		expect(providerReady(noKey, IMG)).toBe(false);
		expect(
			providerReady(row({ id: "fal-video", connection: "unsupported" }), IMG, [
				{ provider: "fal-video", state: "configured" },
			]),
		).toBe(true);
		expect(providerReady(cloud, "text_to_speech")).toBe(false);
	});

	test("a refused key or an unreachable service is not ready, even when the catalog lists the key as configured", () => {
		const configured = [
			{ provider: "openrouter", state: "configured" as const },
		];
		for (const connection of [
			"rejected",
			"unreachable",
			"key_missing",
		] as const)
			expect(
				providerReady(row({ id: "openrouter", connection }), IMG, configured),
			).toBe(false);
		// a key present but not checked yet is ready
		expect(
			providerReady(
				row({ id: "openrouter", connection: "unchecked" }),
				IMG,
				configured,
			),
		).toBe(true);
		// so a refused first provider is skipped for the next ready one
		expect(
			firstReadyProvider(
				[row({ id: "openrouter", connection: "rejected" }), cloud2],
				IMG,
				configured,
			),
		).toBe("fal-video");
	});

	test("a server-type local provider is ready only with an answering server and a valid workflow folder", () => {
		const folder = [model({ availability: "installed" })];
		expect(providerReady(comfy(), IMG)).toBe(false);
		expect(providerReady(comfy({ connection: "connected" }), IMG)).toBe(false);
		expect(providerReady(comfy({ models: folder }), IMG)).toBe(false);
		expect(
			providerReady(comfy({ connection: "connected", models: folder }), IMG),
		).toBe(true);
	});

	test("a local tool provider is ready when a model is installed and its tools are there", () => {
		const local = row({
			id: "stable-audio",
			runs: "local",
			tools: "available",
			models: [model({ availability: "installed" })],
		});
		expect(providerReady(local, IMG)).toBe(true);
		expect(providerReady({ ...local, tools: "missing" }, IMG)).toBe(false);
	});
});

describe("which providers are listed (#1231)", () => {
	test("a server-type provider that does not answer and has no folder is hidden; the others stay", () => {
		const ids = (rows: Row[], chosen = "") =>
			listedProviders(rows, IMG, chosen).map((p) => p.id);
		expect(ids([comfy(), cloud, noKey])).toEqual(["openrouter", "fal-video"]);
		expect(ids([comfy({ connection: "connected" }), cloud])).toEqual([
			"openrouter",
			"comfyui",
		]);
		expect(
			ids([comfy({ models: [model({ availability: "installed" })] }), cloud]),
		).toEqual(["openrouter", "comfyui"]);
	});

	test("the provider the person chose is always listed, even when it stopped answering", () => {
		expect(
			listedProviders([comfy(), cloud], IMG, "comfyui").map((p) => p.id),
		).toEqual(["openrouter", "comfyui"]);
	});

	test("only providers with the capability are listed; cloud first, then this machine", () => {
		const local = row({ id: "local-tool", runs: "local", tools: "available" });
		expect(listedProviders([local, cloud], IMG).map((p) => p.id)).toEqual([
			"openrouter",
			"local-tool",
		]);
		expect(listedProviders([cloud], "text_to_speech")).toEqual([]);
	});
});

describe("the first ready provider (#1231)", () => {
	test("the first ready one in list order; a down ComfyUI is skipped, OpenRouter is picked", () => {
		expect(firstReadyProvider([comfy(), cloud], IMG)).toBe("openrouter");
		expect(firstReadyProvider([noKey, cloud], IMG)).toBe("openrouter");
	});

	test("none ready gives an empty id", () => {
		expect(firstReadyProvider([comfy(), noKey], IMG)).toBe("");
		expect(firstReadyProvider([], IMG)).toBe("");
	});

	test("only server-type providers that were not asked yet are probed", () => {
		expect(serversToProbe([comfy(), cloud], IMG)).toEqual(["comfyui"]);
		expect(serversToProbe([comfy({ connection: "connected" })], IMG)).toEqual(
			[],
		);
		expect(serversToProbe([comfy()], "text_to_speech")).toEqual([]);
		// asked again (focus, settings closed): every server-type provider, so a stopped one shows too
		expect(
			serversToProbe([comfy({ connection: "connected" }), cloud], IMG, true),
		).toEqual(["comfyui"]);
	});
});

// 619d43f47, f7878cf08: a cached model cannot make a rejected cloud key or stopped local server usable.
test("the picker selects the first usable provider across connection, installation, tool and catalogue states", () => {
	for (const connection of [
		"connected",
		"unchecked",
		"key_missing",
		"unreachable",
		"rejected",
	] as const) {
		for (const installed of [false, true])
			for (const answering of [false, true])
				for (const tools of ["available", "missing"] as const)
					for (const cached of [false, true]) {
						const local = comfy({
							tools,
							connection: answering ? "connected" : "unreachable",
							models: [
								model({ availability: installed ? "installed" : "missing" }),
							],
						});
						const api = row({ id: "api", connection });
						const rows = [local, api];
						const catalog = cached
							? [{ provider: api.id, state: "configured" as const }]
							: [];
						const apiWorks =
							connection === "connected" ||
							(connection === "unchecked" && cached);
						const localWorks = installed && answering && tools === "available";
						const state = JSON.stringify({
							connection,
							installed,
							answering,
							tools,
							cached,
						});
						for (const order of [rows, [...rows].reverse()]) {
							expect(firstReadyProvider(order, IMG, catalog), state).toBe(
								apiWorks ? api.id : localWorks ? local.id : "",
							);
							expect(
								listedProviders(order, IMG).map((p) => p.id),
								state,
							).toEqual(answering || installed ? [api.id, local.id] : [api.id]);
							expect(
								listedProviders(order, IMG, local.id).map((p) => p.id),
								state,
							).toContain(local.id);
							expect(serversToProbe(order, IMG, true), state).toEqual([
								local.id,
							]);
						}
					}
	}
});
