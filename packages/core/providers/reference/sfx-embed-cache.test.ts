// The cross-run 소리 묘사 cache and the audio_embedding registration: the CLAP model is data in models.json, a fake
// provider answers through the same capability, and a second run asks the provider for nothing.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bindEmbedder,
	embeddingModelKey,
	type SfxEmbedder,
} from "../audio/embedding.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { ModelCatalog } from "../catalog.ts";
import { ProviderRegistry } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import {
	FAKE_EMBEDDING_MODEL,
	FakeEmbeddingProvider,
	registerProviders,
} from "../test/fake-embedding.ts";
import { CLAP_MODEL, clapParams } from "./sfx-embed.ts";
import { cachedEmbedder, pruneEmbedCache } from "./sfx-embed-cache.ts";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fishcutembc."));
	temps.push(d);
	return d;
};
const ctx = () => ({ workDir: temp() }) as never;

function counting(): { embedder: SfxEmbedder; calls: string[] } {
	const provider = new FakeEmbeddingProvider();
	const model = FAKE_EMBEDDING_MODEL as never;
	const inner = bindEmbedder(provider, model);
	const calls: string[] = [];
	return {
		calls,
		embedder: {
			embed(clips, texts, c) {
				calls.push(`${clips.length}/${texts.length}`);
				return inner.embed(clips, texts, c);
			},
		},
	};
}

describe("audio_embedding registration", () => {
	// a3ce446f7 (#1435): the registered CLAP model accepts pinned revisions and keeps a distinct cache identity for each.
	test("choosing a CLAP repository or revision cannot reuse a different model's embeddings", () => {
		const { catalog, registry } = createDefaultProviders();
		const shipped = catalog.pick(CAPABILITIES.audioEmbedding, "auto");
		if (!shipped) throw new Error("missing audio embedding model");
		const keys = new Set<string>();
		for (const repo of ["example/sounds-a", "example/sounds-b"]) {
			for (const revision of ["0", "1", "a", "f"].map((char) =>
				char.repeat(40),
			)) {
				const model = {
					...shipped,
					params: { ...shipped.params, repo, revision },
				};
				expect(
					registry.require(shipped.served_by, CAPABILITIES.audioEmbedding).id,
				).toBe("clap");
				expect(clapParams(model)).toMatchObject({ repo, revision });
				const key = embeddingModelKey(model);
				expect(keys.has(key)).toBe(false);
				keys.add(key);
			}
		}
	});
	test("CLAP is a catalog model of the capability with the pinned repo and revision", () => {
		const { catalog, registry } = createDefaultProviders();
		const model = catalog.pick(CAPABILITIES.audioEmbedding, "auto");
		expect(model?.id).toBe("clap-htsat-unfused");
		expect(model?.served_by).toBe("clap");
		expect(clapParams(model as never)).toEqual({
			repo: CLAP_MODEL.repo,
			revision: CLAP_MODEL.revision,
			device: "auto",
		});
		expect(
			registry
				.require("clap", CAPABILITIES.audioEmbedding)
				.implements(CAPABILITIES.audioEmbedding),
		).toBe(true);
	});
	test("a model without a pinned revision is refused", () => {
		expect(() =>
			clapParams({
				id: "x",
				params: { repo: "a/b", revision: "main" },
			} as never),
		).toThrow(/revision/);
	});
	test("a fake provider registers through the same seam", async () => {
		const registry = new ProviderRegistry();
		const catalog = new ModelCatalog();
		registerProviders(registry, catalog);
		const model = catalog.pick(
			CAPABILITIES.audioEmbedding,
			"auto",
			"fake-embedding-model",
		);
		expect(model).toBeDefined();
		const file = join(temp(), "a.wav");
		writeFileSync(file, "abc");
		const got = await bindEmbedder(
			registry.require("fake-embedding", CAPABILITIES.audioEmbedding),
			model as never,
		).embed([{ id: "a", path: file }], ["pop"], ctx());
		expect(got.clips[0]?.embedding?.length).toBe(16);
		expect(got.texts.get("pop")?.length).toBe(16);
	});
});

describe("cross-run cache", () => {
	test("the second run asks the model for nothing and gets the same numbers", async () => {
		const dir = temp();
		const a = join(temp(), "a.wav");
		const b = join(temp(), "b.wav");
		writeFileSync(a, "sound-a");
		writeFileSync(b, "sound-b");
		const opts = {
			dir,
			modelKey: embeddingModelKey(FAKE_EMBEDDING_MODEL as never),
			modelLabel: "fake",
		};
		const one = counting();
		const first = await cachedEmbedder(one.embedder, opts).embed(
			[
				{ id: "a", path: a },
				{ id: "b", path: b },
			],
			["pop", "ding"],
			ctx(),
		);
		expect(one.calls).toEqual(["2/2"]);
		const two = counting();
		const cached = cachedEmbedder(two.embedder, opts);
		const second = await cached.embed(
			[
				{ id: "b", path: b },
				{ id: "a2", path: a },
			],
			["ding", "pop"],
			ctx(),
		);
		expect(two.calls).toEqual([]);
		expect(cached.stats).toEqual({ hits: 4, misses: 0 });
		expect(second.clips[0]?.embedding).toEqual(first.clips[1]?.embedding);
		expect(second.clips[1]).toMatchObject({
			id: "a2",
			embedding: first.clips[0]?.embedding,
		});
		expect(second.texts.get("pop")).toEqual(first.texts.get("pop") as never);
	});
	test("changed bytes, a different stretch, another model or revision are misses; only the misses are asked", async () => {
		const dir = temp();
		const f = join(temp(), "a.wav");
		writeFileSync(f, "model-a");
		const base = { dir, modelKey: "m|r|1", modelLabel: "m" };
		const first = counting();
		await cachedEmbedder(first.embedder, base).embed(
			[{ id: "a", path: f }],
			["pop"],
			ctx(),
		);
		writeFileSync(f, "model-b");
		const edited = counting();
		await cachedEmbedder(edited.embedder, base).embed(
			[{ id: "a", path: f }],
			["pop"],
			ctx(),
		);
		expect(edited.calls).toEqual(["1/0"]); // the text sentence is still cached
		const stretch = counting();
		await cachedEmbedder(stretch.embedder, base).embed(
			[{ id: "a", path: f, start_s: 0.5, end_s: 1 }],
			[],
			ctx(),
		);
		expect(stretch.calls).toEqual(["1/0"]);
		const other = counting();
		await cachedEmbedder(other.embedder, { ...base, modelKey: "m|r|2" }).embed(
			[{ id: "a", path: f }],
			["pop"],
			ctx(),
		);
		expect(other.calls).toEqual(["1/1"]);
	});
	test("unreadable files are not cached", async () => {
		const dir = temp();
		const c = counting();
		const e = cachedEmbedder(c.embedder, {
			dir,
			modelKey: "m",
			modelLabel: "m",
		});
		const got = await e.embed(
			[{ id: "gone", path: join(dir, "nope.wav") }],
			[],
			ctx(),
		);
		expect(got.clips[0]?.error).not.toBeNull();
		await e.embed([{ id: "gone", path: join(dir, "nope.wav") }], [], ctx());
		expect(c.calls).toEqual(["1/0", "1/0"]);
	});
	test("the folder is capped: the least recently used files go first", () => {
		const dir = temp();
		const sub = join(dir, "m");
		mkdirSync(sub);
		for (let i = 0; i < 6; i++) {
			const f = join(sub, `${i}.json`);
			writeFileSync(f, "x".repeat(10));
			const t = new Date(1_700_000_000_000 + i * 1000);
			require("node:fs").utimesSync(f, t, t);
		}
		expect(pruneEmbedCache(dir, { max_entries: 4, max_bytes: 1000 })).toBe(2);
		expect(readdirSync(sub).sort()).toEqual([
			"2.json",
			"3.json",
			"4.json",
			"5.json",
		]);
		expect(pruneEmbedCache(dir, { max_entries: 100, max_bytes: 25 })).toBe(2);
		expect(readdirSync(sub).sort()).toEqual(["4.json", "5.json"]);
	});
});
