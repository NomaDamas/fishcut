// Provider base contract: registry, catalog, the local file-in/file-out exchange (with a fake program), the
// API gate. Fast; no models.
import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
	ApiProvider,
	CAPABILITIES,
	createDefaultProviders,
	type ExchangeFiles,
	LocalProvider,
	loadProviders,
	ModelCatalog,
	modelSummary,
	PROVIDER_MODULES_ENV,
	ProviderError,
	ProviderRegistry,
	type RunContext,
} from "./index.ts";
import { FakeTtsProvider } from "./test/fake-speech.ts";

function work(): string {
	return mkdtempSync(join(tmpdir(), "fc-prov."));
}

class ShellProvider extends LocalProvider {
	readonly id = "shell";
	readonly label = "shell";
	readonly capabilities = ["test_cap"];
	constructor(private readonly script: string) {
		super();
	}
	protected command(files: ExchangeFiles): string[] {
		return ["sh", "-c", this.script, "sh", files.request, files.result];
	}
	run(request: object, ctx: RunContext) {
		return this.exchange<{ echo: unknown }>("x", request, ctx);
	}
}

describe("registry", () => {
	test("register, require by capability, reject duplicates and bad ids", () => {
		const r = new ProviderRegistry().register(new FakeTtsProvider());
		expect(r.require("fake-tts", CAPABILITIES.textToSpeech).id).toBe(
			"fake-tts",
		);
		expect(() => r.require("fake-tts", CAPABILITIES.alignment)).toThrow(
			"does not implement",
		);
		expect(() => r.require("nope", CAPABILITIES.alignment)).toThrow(
			"not registered",
		);
		expect(() => r.register(new FakeTtsProvider())).toThrow("already");
		expect(r.forCapability(CAPABILITIES.textToSpeech).map((p) => p.id)).toEqual(
			["fake-tts"],
		);
	});
});

describe("model catalog", () => {
	test("every shipped model is served by a shipped provider of its capability", () => {
		const { registry, catalog } = createDefaultProviders();
		expect(catalog.list().length).toBeGreaterThan(0);
		for (const m of catalog.list())
			expect(registry.require(m.served_by, m.capability).id).toBe(m.served_by);
		// #866: Supertonic 3 is the Korean default (the previous free product default), Qwen3-TTS the English one
		expect(catalog.defaultFor(CAPABILITIES.textToSpeech, "ko")?.id).toBe(
			"supertonic-3",
		);
		expect(catalog.defaultFor(CAPABILITIES.textToSpeech, "en")?.id).toBe(
			"qwen3-tts-customvoice-1.7b",
		);
		expect(catalog.defaultFor(CAPABILITIES.alignment, "en")?.id).toBe(
			"whisper-large-v3-turbo",
		);
		// #827: the language picks the align model
		const align = catalog.get("whisper-large-v3-turbo");
		expect(
			(align?.params.align_models as { ko: string } | undefined)?.ko,
		).toContain("korean");
	});

	test("rejects two defaults for one language and malformed entries", () => {
		const c = ModelCatalog.shipped();
		expect(() =>
			c.add({
				id: "another",
				capability: CAPABILITIES.textToSpeech,
				served_by: "x",
				label: "x",
				languages: ["ko"],
				default_for: ["ko"],
				params: {},
			}),
		).toThrow("both the text_to_speech default for ko");
		expect(() => new ModelCatalog([{ id: "Bad Id" }])).toThrow("id must match");
		expect(c.pick(CAPABILITIES.alignment, "ko", "qwen3-tts-base-1.7b")).toBe(
			undefined,
		);
	});

	test("preset voices are data outside params; the screen's summary carries them", () => {
		const c = ModelCatalog.shipped();
		const ko = c.defaultFor(CAPABILITIES.textToSpeech, "ko");
		expect(modelSummary(ko as NonNullable<typeof ko>).default_voice).toEqual({
			ko: "M1",
		});
		const tts = c.defaultFor(CAPABILITIES.textToSpeech, "en");
		expect(tts).toBeDefined();
		const summary = modelSummary(tts as NonNullable<typeof tts>);
		expect(summary.voice_mode).toBe("preset");
		expect(summary.default_voice).toEqual({ ko: "sohee", en: "ryan" });
		// every default voice is in the list a person picks from
		for (const v of Object.values(summary.default_voice))
			expect(summary.voices.map((x) => x.id)).toContain(v);
		// the list is not part of params (the speech clip cache key)
		expect("voices" in (tts?.params ?? {})).toBe(false);
		// clone voices have no fixed list
		const clone = c.get("qwen3-tts-base-1.7b");
		expect(modelSummary(clone as NonNullable<typeof clone>).voices).toEqual([]);
		const entry = {
			id: "v",
			capability: CAPABILITIES.textToSpeech,
			served_by: "x",
			label: "x",
			languages: ["ko"],
			default_for: [],
			params: {},
		};
		expect(
			() => new ModelCatalog([{ ...entry, voices: [{ id: "a" }] }]),
		).toThrow("non-empty id and label");
		expect(
			() =>
				new ModelCatalog([
					{
						...entry,
						voices: [
							{ id: "a", label: "A" },
							{ id: "a", label: "B" },
						],
					},
				]),
		).toThrow('names "a" twice');
	});

	test("modules named in the environment add providers and models", () => {
		const set = loadProviders({
			[PROVIDER_MODULES_ENV]: join(import.meta.dir, "test/fake-speech.ts"),
		});
		expect(set.registry.get("fake-align")?.id).toBe("fake-align");
		expect(set.catalog.get("fake-tts-model")?.served_by).toBe("fake-tts");
	});
});

describe("local provider exchange", () => {
	test("request file in, progress lines, result file out", async () => {
		const dir = work();
		try {
			const p = new ShellProvider(
				`echo '{"progress":0.5,"message":"half"}'; echo log; cat "$1" > "$2"`,
			);
			const seen: [number, string | undefined][] = [];
			const out = await p.run(
				{ echo: "안녕" },
				{ workDir: dir, progress: (f, m) => seen.push([f, m]) },
			);
			expect(out).toEqual({ echo: "안녕" });
			expect(seen).toEqual([[0.5, "half"]]);
			expect(statSync(join(dir, "x.request.json")).mode & 0o777).toBe(0o600);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("failures are machine-readable", async () => {
		const dir = work();
		try {
			const fail = new ShellProvider(`echo boom >&2; exit 4`);
			const e1 = await fail.run({}, { workDir: dir }).catch((e) => e);
			expect(e1).toBeInstanceOf(ProviderError);
			expect(e1.code).toBe("provider_failed");
			expect(e1.message).toContain("boom");
			const silent = new ShellProvider(`true`);
			expect(
				(await silent.run({}, { workDir: dir }).catch((e) => e)).code,
			).toBe("no_result");
			const garbage = new ShellProvider(`echo nope > "$2"`);
			expect(
				(await garbage.run({}, { workDir: dir }).catch((e) => e)).code,
			).toBe("bad_result");
			const ac = new AbortController();
			const slow = new ShellProvider(`sleep 5`);
			const pending = slow.run({}, { workDir: dir, signal: ac.signal });
			setTimeout(() => ac.abort(), 50);
			expect((await pending.catch((e) => e)).code).toBe("cancelled");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("local provider process lifecycle", () => {
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	const readPid = (file: string) => Number(readFileSync(file, "utf8").trim());

	test("the program's exit ends the run even when a grandchild holds stdout; the grandchild is stopped and reported", async () => {
		const dir = work();
		try {
			const pidFile = join(dir, "grandchild.pid");
			const p = new ShellProvider(
				`sleep 30 & echo $! > "${pidFile}"; cat "$1" > "$2"`,
			);
			const notes: string[] = [];
			const started = Date.now();
			const out = await p.run(
				{ echo: 1 },
				{ workDir: dir, notice: (m) => notes.push(m) },
			);
			expect(out).toEqual({ echo: 1 });
			expect(Date.now() - started).toBeLessThan(5000);
			const pid = readPid(pidFile);
			await Bun.sleep(100);
			expect(alive(pid)).toBe(false);
			expect(notes.length).toBe(1);
			expect(notes[0]).toContain(String(pid));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a grandchild that ignores SIGTERM is killed after the grace", async () => {
		const dir = work();
		process.env.FISHCUT_GROUP_GRACE_MS = "300";
		try {
			const pidFile = join(dir, "grandchild.pid");
			const p = new ShellProvider(
				`(trap '' TERM; exec sleep 30) & echo $! > "${pidFile}"; cat "$1" > "$2"`,
			);
			await p.run({}, { workDir: dir });
			await Bun.sleep(100);
			expect(alive(readPid(pidFile))).toBe(false);
		} finally {
			delete process.env.FISHCUT_GROUP_GRACE_MS;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a non-zero exit still fails with the output tail while a grandchild holds stdout", async () => {
		const dir = work();
		try {
			const p = new ShellProvider(`sleep 30 & echo boom >&2; exit 3`);
			const e = await p.run({}, { workDir: dir }).catch((x) => x);
			expect(e.code).toBe("provider_failed");
			expect(e.message).toContain("boom");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("cancel signals the whole group, so the leader's children stop too", async () => {
		const dir = work();
		try {
			const pidFile = join(dir, "child.pid");
			// the leader waits on a child that ignores nothing; both must die on one signal to the group
			const p = new ShellProvider(`sleep 30 & echo $! > "${pidFile}"; wait`);
			const ac = new AbortController();
			const pending = p.run({}, { workDir: dir, signal: ac.signal });
			while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").trim())
				await Bun.sleep(20);
			const child = readPid(pidFile);
			expect(alive(child)).toBe(true);
			ac.abort();
			expect((await pending.catch((e) => e)).code).toBe("cancelled");
			await Bun.sleep(100);
			expect(alive(child)).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("cancel removes the exchange's own files and reports what else the program left", async () => {
		const dir = work();
		try {
			const p = new ShellProvider(
				`echo partial > "$(dirname "$1")/scratch.tmp"; echo partial > "$2.part"; sleep 30`,
			);
			const ac = new AbortController();
			const notes: string[] = [];
			const pending = p.run(
				{},
				{ workDir: dir, signal: ac.signal, notice: (m) => notes.push(m) },
			);
			while (!existsSync(join(dir, "scratch.tmp"))) await Bun.sleep(20);
			ac.abort();
			expect((await pending.catch((e) => e)).code).toBe("cancelled");
			expect(readdirSync(dir)).toEqual(["scratch.tmp"]);
			expect(notes.some((m) => m.includes("scratch.tmp"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("api provider gate", () => {
	class PaidTts extends ApiProvider {
		readonly id = "paid";
		readonly label = "paid";
		readonly capabilities = [CAPABILITIES.textToSpeech];
		readonly keyName = "PAID_KEY";
		readonly paid = true;
		keyFor(o: Parameters<ApiProvider["key"]>[0]) {
			return this.key(o);
		}
		request(path: string, text: string) {
			return this.send(path, { workDir: ".", allowPaid: true }, () => ({
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ text }),
			}));
		}
	}
	// 34d5808d8 (#1178): every generated POST forwards the no-redirect policy to the HTTP transport.
	test("the requested route and prompt cannot change how a provider POST handles redirects", async () => {
		const requests: RequestInit[] = [];
		const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
			requests.push(init ?? {});
			return Response.json({ ok: true });
		}) as typeof fetch;
		const provider = new PaidTts({
			baseUrl: "http://localhost",
			keys: () => "fixture",
			fetch: fakeFetch,
		});
		for (const path of ["/speech", "/generate", "/v1/model"]) {
			for (const text of ["hello", "한 줄", "first\nsecond"]) {
				await provider.request(path, text);
				expect(requests.at(-1)).toMatchObject({
					method: "POST",
					redirect: "error",
					body: JSON.stringify({ text }),
				});
			}
		}
	});
	test("no paid call without permission; key only from the reader", async () => {
		const p = new PaidTts();
		expect(() => p.keyFor({})).toThrow("did not allow a paid call");
		expect(() => p.keyFor({ allowPaid: true, keys: () => undefined })).toThrow(
			"paid needs PAID_KEY",
		);
		expect(p.keyFor({ allowPaid: true, keys: () => "k" })).toBe("k");
		expect((await p.available()).ok).toBe(false);
	});
});

// The modules the shims call (python/tts.py, item_timings.py, analyze_ref.py, the Manim runner in visual/manim) are
// command-line tools that take files too; their text talks about assets and anchors of narration, not of the video document, and their own
// tests (python/tests) run them.
const FILE_MODULES = new Set([
	"tts.py",
	"item_timings.py",
	"analyze_ref.py",
	"clock.py",
	"kit.py",
	"prerender.py",
]);
/**
 * Work-folder tool folders under providers/ (list-card build, stick-figure assembly, the 3D kit). They read their own
 * work folders (`assets/`, `script/`) and kit files, and name repository paths (`packages/core/...`); none reads the
 * video document. Their providers hand them request files only (list-card `composition.build`, stage3d-cli.ts), and
 * their own tests (python/tests, stage3d/tests) run them.
 */
const TOOL_DIRS = new Set([
	join("visual", "hyperframes", "python"),
	join("visual", "stage3d"),
]);

// Q13: Python is a provider implementation that takes files and returns files; it never reads the document.
describe("python boundary", () => {
	test("no Python under providers/ touches the video document", () => {
		const files: string[] = [];
		const walk = (d: string) => {
			for (const n of readdirSync(d)) {
				const f = join(d, n);
				if (statSync(f).isDirectory()) {
					if (
						n !== "tests" &&
						n !== "node_modules" &&
						!TOOL_DIRS.has(relative(import.meta.dir, f))
					)
						walk(f);
				} else if (n.endsWith(".py") && !FILE_MODULES.has(n)) files.push(f);
			}
		};
		walk(import.meta.dir);
		expect(files.length).toBeGreaterThanOrEqual(2);
		const forbidden =
			/document\.json|video-document|fishcut\.video|\btracks\b|\bassets\b|\bslots\b|\banchors\b|packages\/core|apps\//;
		const hits = files.flatMap((f) =>
			readFileSync(f, "utf8")
				.split("\n")
				.map((line, i) => ({ line, i }))
				.filter(({ line }) => forbidden.test(line))
				.map(
					({ line, i }) =>
						`${relative(import.meta.dir, f)}:${i + 1}: ${line.trim()}`,
				),
		);
		expect(hits).toEqual([]);
	});
});
