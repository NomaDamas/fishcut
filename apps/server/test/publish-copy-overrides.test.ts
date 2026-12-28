// `publish copy --params {"overrides":...}` (#1658): sets, replaces and clears the video's per-service overrides, refuses a
// wrong shape, and `publish review` of an Instagram channel then shows the override caption. No service is called.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	compose,
	MemoryVault,
	type PublishCopy,
	Publisher,
} from "@fishcut/core/publishing";
import { Project } from "../src/project.ts";
import {
	copyRoute,
	publishWorkerParams,
} from "../src/publishing/publishing.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function world() {
	const root = mkdtempSync(join(tmpdir(), "fishcut-copy-overrides-"));
	dirs.push(root);
	const publisher = new Publisher({
		dir: join(root, "publishing"),
		vault: new MemoryVault(),
		fetch: (() => {
			throw new Error("no network in this test");
		}) as unknown as typeof fetch,
	});
	publisher.store.saveChannel({
		id: "ig",
		platform: "instagram",
		name: "IG",
		createdAt: "2026-11-24T00:00:00Z",
	});
	const projectDir = join(root, "short");
	const project = Project.open(
		projectDir,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "short" },
	);
	mkdirSync(join(projectDir, "exports"), { recursive: true });
	writeFileSync(join(projectDir, "exports", "short.mp4"), "render");
	const save = (body: { [k: string]: Json }) =>
		copyRoute("POST", project, async () => body, publisher);
	const saved = () =>
		publisher.store.state().copies[project.dir] as PublishCopy;
	return { project, publisher, save, saved };
}

const IG = {
	instagram: { title: "핵심 한 줄", description: "핵심 한 줄\n\n핵심 출처" },
};

describe("publish copy overrides (#1658)", () => {
	// e601b470d: the service overrides are a whole replacement; an ordinary copy edit preserves
	// them. Generate every subset and read the newly persisted words after each step.
	test("generated service selections replace, preserve and clear saved overrides", async () => {
		const w = world();
		try {
			const services = ["youtube", "instagram", "tiktok"] as const;
			for (let mask = 7; mask >= 0; mask--) {
				const selected = services.filter((_, i) => (mask & (1 << i)) !== 0);
				const overrides = Object.fromEntries(
					selected.map((service) => [
						service,
						{ title: `${service}-${mask}`, description: `caption ${mask}` },
					]),
				);
				await w.save({ overrides });
				const expected = selected.length ? overrides : undefined;
				expect(w.saved().overrides).toEqual(expected);
				await w.save({ title: `shared-${mask}` });
				expect(w.saved().overrides).toEqual(expected);
				expect(w.saved().title).toBe(`shared-${mask}`);
			}
		} finally {
			w.project.close();
		}
	});

	test("sets the overrides and records the step", async () => {
		const w = world();
		await w.save({ title: "공통 제목", overrides: IG });
		expect(w.saved().overrides).toEqual(IG as never);
		const h = w.publisher.copyOf(w.project.dir).history;
		expect(h.at(-1)?.label).toContain("채널별 글");
	});

	test("replaces the whole set, not merges", async () => {
		const w = world();
		await w.save({ title: "t", overrides: IG });
		await w.save({ overrides: { youtube: { tags: ["a"] } } });
		expect(w.saved().overrides).toEqual({ youtube: { tags: ["a"] } });
	});

	test("{} clears; leaving it out keeps", async () => {
		const w = world();
		await w.save({ title: "t", overrides: IG });
		await w.save({ title: "t2" });
		expect(w.saved().overrides).toEqual(IG as never);
		await w.save({ overrides: {} });
		expect(w.saved().overrides).toBeUndefined();
		expect(w.saved().title).toBe("t2");
	});

	test("refuses a wrong shape and saves nothing", async () => {
		const w = world();
		await w.save({ title: "t", overrides: IG });
		const bad: Json[] = [
			[],
			"x",
			null,
			{ facebook: { title: "x" } },
			{ instagram: "x" },
			{ instagram: { title: 1 } },
			{ instagram: { tags: "a" } },
			{ instagram: { tags: [1] } },
			{ instagram: { caption: "x" } },
		];
		for (const overrides of bad) {
			let code = "";
			try {
				await w.save({ overrides });
			} catch (e) {
				code = (e as { code?: string }).code ?? "thrown";
			}
			expect(code).not.toBe("");
		}
		expect(w.saved().overrides).toEqual(IG as never);
	});

	test("publish review of the Instagram channel shows the override caption", async () => {
		const w = world();
		await w.save({
			title: "공통 제목",
			description: "공통 설명",
			overrides: IG,
		});
		const params = publishWorkerParams(
			w.project,
			{ channel: "ig" },
			w.publisher,
			false,
		);
		const channel = w.publisher.store.findChannel("ig");
		if (!channel) throw new Error("channel");
		const composed = compose({
			channel,
			copy: params.copy as unknown as PublishCopy,
		} as never);
		expect(composed.caption).toBe("핵심 한 줄\n\n핵심 한 줄\n\n핵심 출처");
	});
});
