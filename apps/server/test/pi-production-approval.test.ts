import { expect, setSystemTime, test } from "bun:test";
import { createDefaultProviders } from "@fishcut/core/providers";
import { PiProductionApprovals } from "../src/pi-production-approval.ts";

const speech = {
	model: "provider/voice-1",
	operation: "speech.synthesize",
} as const;

test("only the matching project's exact request can approve one invocation", async () => {
	const approvals = new PiProductionApprovals();
	const answer = approvals.request("first", speech);
	const otherAnswer = approvals.request("second", {
		model: "provider/video-1",
		operation: "video.generate",
	});
	const pending = approvals.pending("first");
	const other = approvals.pending("second");
	if (!pending || !other) throw new Error("approval request was not created");
	const { id } = pending;
	expect(pending).toEqual({ ...speech, id });
	expect(id).toMatch(/^[0-9a-f-]{36}$/);
	expect(other.id).not.toBe(id);
	expect(approvals.resolve("first", other.id, true)).toBe(false);
	expect(approvals.resolve("second", id, true)).toBe(false);
	expect(approvals.pending("first")?.id).toBe(id);
	expect(approvals.resolve("first", id, true)).toBe(true);
	expect(approvals.resolve("first", id, true)).toBe(false);
	expect(await answer).toBe(true);
	expect(approvals.pending("first")).toBeUndefined();
	expect(approvals.resolve("second", other.id, false)).toBe(true);
	expect(await otherAnswer).toBe(false);

	const next = approvals.request("first", speech);
	const nextId = approvals.pending("first")?.id;
	if (!nextId) throw new Error("second approval request was not created");
	expect(nextId).not.toBe(id);
	expect(approvals.resolve("first", id, true)).toBe(false);
	expect(approvals.resolve("first", nextId, false)).toBe(true);
	expect(await next).toBe(false);
});

test("duplicate requests cannot overwrite the pending invocation; its public record is copied", async () => {
	const approvals = new PiProductionApprovals();
	const answer = approvals.request("first", speech);
	const pending = approvals.pending("first");
	if (!pending) throw new Error("missing pending request");
	const { id } = pending;
	pending.id = "not-the-original";
	expect(
		await approvals.request("first", { ...speech, model: "provider/voice-2" }),
	).toBe(false);
	expect(approvals.pending("first")).toEqual({ ...speech, id });
	approvals.cancel("first");
	expect(await answer).toBe(false);
	expect(approvals.resolve("first", id, true)).toBe(false);
});

test("aborted or canceled sessions unblock without letting an old signal affect the next approval", async () => {
	const approvals = new PiProductionApprovals();
	expect(await approvals.request("first", speech, AbortSignal.abort())).toBe(
		false,
	);
	expect(approvals.pending("first")).toBeUndefined();
	const firstController = new AbortController();
	const first = approvals.request("first", speech, firstController.signal);
	const firstId = approvals.pending("first")?.id;
	approvals.cancel("first");
	expect(await first).toBe(false);
	const secondController = new AbortController();
	const second = approvals.request("first", speech, secondController.signal);
	const secondId = approvals.pending("first")?.id;
	if (!firstId || !secondId) throw new Error("missing approval ID");
	firstController.abort();
	expect(approvals.pending("first")?.id).toBe(secondId);
	secondController.abort();
	expect(await second).toBe(false);
	expect(approvals.pending("first")).toBeUndefined();
	expect(approvals.resolve("first", firstId, true)).toBe(false);
	expect(approvals.resolve("first", secondId, true)).toBe(false);
});

test("a new daemon has no reusable approvals and unrecognized operations stay unavailable", async () => {
	const approvals = new PiProductionApprovals();
	expect(
		await approvals.request("first", {
			model: "provider/model",
			operation: "unknown",
		}),
	).toBe(false);
	expect(
		await approvals.request("first", {
			model: "https://provider.invalid",
			operation: "speech.sample",
		}),
	).toBe(false);
	expect(approvals.pending("first")).toBeUndefined();
	const inFlight = approvals.request("first", speech);
	const id = approvals.pending("first")?.id;
	if (!id) throw new Error("missing pending request");
	const restarted = new PiProductionApprovals();
	expect(restarted.pending("first")).toBeUndefined();
	expect(restarted.resolve("first", id, true)).toBe(false);
	approvals.cancel("first");
	expect(await inFlight).toBe(false);
});

test("visual approval uses catalog provider, option prices and the cap for exactly one call", async () => {
	const set = createDefaultProviders();
	const video = set.catalog.get("fal-wan-27");
	if (!video) throw new Error("missing video model");
	const { price: _price, ...base } = video;
	set.catalog.add({
		...base,
		id: "selected-video",
		params: {
			...base.params,
			discovery_options: { duration: "10", resolution: "1080p" },
		},
	});
	const approvals = new PiProductionApprovals(() => set);
	setSystemTime(new Date("2026-12-01"));
	try {
		for (const [model, operation, provider, estimate] of [
			["selected-video", "video.generate", "fal-video", 1.5],
			["openrouter-seedream-4-5", "image.generate", "openrouter", 0.04],
			["openrouter-gpt-image-2", "image.generate", "openrouter", undefined],
		] as const) {
			const answer = approvals.request("project", {
				model,
				operation,
				estimated_usd: 0,
				provider: "untrusted",
				max_cost_usd: 2,
			});
			const pending = approvals.pending("project");
			expect(pending).toMatchObject({ provider, max_cost_usd: 2 });
			expect(pending?.estimated_usd).toBe(estimate);
			approvals.cancel("project");
			expect(await answer).toBe(false);
		}
		expect(() =>
			approvals.request("project", {
				model: video.id,
				operation: "video.generate",
				max_cost_usd: 0,
			}),
		).toThrow("above 0");
		expect(approvals.pending("project")).toBeUndefined();
	} finally {
		setSystemTime();
	}
});
