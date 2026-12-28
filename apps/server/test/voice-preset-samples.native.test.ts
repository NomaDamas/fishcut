// 목소리 프리셋의 시험 듣기 (#2290): `GET /api/voice-presets/:id/sample`, the settings' play button of a voice preset. A
// local model reads a fixed line of the preset's language once and the file answers after that; a preset of an API model
// is refused, never read; no job record and no project is involved. The lane on its own (who still listens, the time
// limit, the daemon's stop) is tested with the posters' stand-in worker, for exact timing.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProviders } from "@fishcut/core/providers";
import { Daemon } from "../src/daemon.ts";
import {
	VoicePresetSamples,
	voicePresetSampleRoute,
} from "../src/speech/voice-preset-samples.ts";
import { VoicePresetStore } from "../src/speech/voice-presets.ts";

const MODULES = join(import.meta.dir, "fixtures/generation-provider.ts");
const previous = process.env.FISHCUT_PROVIDER_MODULES;
let root: string;
let daemon: Daemon;
const url = (id: string) =>
	`/api/voice-presets/${encodeURIComponent(id)}/sample`;
const ask = (path: string, init: RequestInit = {}) =>
	fetch(`http://localhost${path}`, {
		...init,
		unix: daemon.socketPath,
	} as RequestInit);
const save = async (id: string, fields: object) => {
	const res = await ask("/api/voice-presets", {
		method: "POST",
		body: JSON.stringify({
			id,
			label: "두부 목소리",
			language: "ko",
			model: "fake-tts-model",
			voice: "y",
			rate: 6,
			...fields,
		}),
	});
	expect(res.status).toBe(200);
};
const kept = () => {
	const dir = join(root, "data/cache/speech-samples");
	return existsSync(dir) ? readdirSync(dir) : [];
};
const refused = async (id: string) => {
	const res = await ask(url(id));
	return [res.status, (await res.json()).error.code];
};

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "fc-preset-samples."));
	process.env.FISHCUT_PROVIDER_MODULES = MODULES;
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
});
afterAll(async () => {
	await daemon.stop();
	if (previous === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = previous;
	rmSync(root, { recursive: true, force: true });
});

test("a preset of a local model reads its line once, without a project or a job record", async () => {
	await save("my.y", {});
	const first = await ask(url("my.y"));
	expect(first.status).toBe(200);
	expect(first.headers.get("content-type")).toBe("audio/wav");
	const bytes = new Uint8Array(await first.arrayBuffer());
	expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");
	expect(daemon.jobs.list()).toEqual([]);
	const [file, ...others] = kept();
	expect(others).toEqual([]);
	const made = statSync(join(root, "data/cache/speech-samples", file ?? ""));

	const again = await ask(url("my.y"));
	expect(new Uint8Array(await again.arrayBuffer())).toEqual(bytes);
	expect(kept()).toEqual([file as string]);
	expect(
		statSync(join(root, "data/cache/speech-samples", file ?? "")).mtimeMs,
	).toBe(made.mtimeMs);

	// the same id with another speed or language is another sound
	await save("my.y", { rate: 4 });
	expect((await ask(url("my.y"))).status).toBe(200);
	await save("my.y", { rate: 4, language: "en" });
	expect((await ask(url("my.y"))).status).toBe(200);
	expect(kept()).toHaveLength(3);
});

test("a preset of an API model is never read here, and one that is not there is not found", async () => {
	await save("my.paid", { model: "paid-text_to_speech", voice: "x" });
	const before = kept();
	expect(await refused("my.paid")).toEqual([404, "no_preview"]);
	expect(await refused("my.nobody")).toEqual([404, "not_found"]);
	expect(kept()).toEqual(before);
});

test("a reading longer than Bun's own limit of 10 seconds is answered over the socket and over the port", async () => {
	const file = join(root, "slow.wav");
	writeFileSync(file, "RIFF");
	const read = spyOn(daemon.voicePresetSamples, "file").mockImplementation(
		async () => {
			await Bun.sleep(13_000);
			return file;
		},
	);
	try {
		const { port, token } = JSON.parse(
			readFileSync(join(root, "data/daemon.json"), "utf8"),
		);
		const answers = await Promise.all([
			ask(url("my.y")),
			fetch(`http://127.0.0.1:${port}${url("my.y")}`, {
				headers: { authorization: `Bearer ${token}` },
			}),
		]);
		expect(await Promise.all(answers.map((a) => a.text()))).toEqual([
			"RIFF",
			"RIFF",
		]);
		// a cut connection would hide behind the client's own second try, which reads everything again
		expect(read).toHaveBeenCalledTimes(2);
	} finally {
		read.mockRestore();
	}
}, 30_000);

/** The lane alone. A clone voice of the fake model may have any name, and the stand-in worker does what the name says. */
describe("the lane", () => {
	const STAND_IN = join(import.meta.dir, "fixtures/poster-stand-in-worker.ts");
	const lanes: VoicePresetSamples[] = [];
	afterAll(() => {
		for (const lane of lanes) lane.stop();
	});
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	async function until<T>(
		what: string,
		get: () => T | undefined | false,
	): Promise<T> {
		const deadline = Date.now() + 10_000;
		for (;;) {
			const v = get();
			if (v) return v;
			if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
			await Bun.sleep(20);
		}
	}
	function lane(name: string, voices: string[], timeLimitMs?: number) {
		const data = join(root, "lanes", name);
		mkdirSync(join(data, "cache/speech-samples"), { recursive: true });
		const store = new VoicePresetStore(data);
		for (const voice of voices)
			store.save({
				id: `my.${voice.replace(/[^a-z0-9]/g, "-")}`,
				label: voice,
				language: "ko",
				model: "fake-tts-model",
				voice,
				voice_mode: "clone",
			});
		const set = loadProviders({ FISHCUT_PROVIDER_MODULES: MODULES });
		const samples = new VoicePresetSamples(() => set, store, data, {
			worker: STAND_IN,
			...(timeLimitMs ? { timeLimitMs } : {}),
		});
		lanes.push(samples);
		const started = () =>
			readdirSync(data)
				.filter((f) => f.startsWith("started-"))
				.map((f) => Number(readFileSync(join(data, f), "utf8")));
		return { samples, started };
	}
	const failure = (asked: Promise<string>) =>
		asked.then(
			() => "made",
			// biome-ignore lint/suspicious/noExplicitAny: the refusal's code is what is read
			(error: any) => error.body?.code,
		);

	test("two who ask for the same sound share one reading; it stops when the last of them leaves", async () => {
		const { samples, started } = lane("leave", ["hang"]);
		const a = new AbortController();
		const b = new AbortController();
		const first = failure(samples.file("my.hang", a.signal));
		const second = failure(samples.file("my.hang", b.signal));
		const pid = await until("worker", () => started()[0]);
		a.abort();
		expect(await first).toBe("canceled");
		await Bun.sleep(200);
		expect(alive(pid)).toBe(true);
		b.abort();
		expect(await second).toBe("canceled");
		await until("worker gone", () => !alive(pid));
		expect(started()).toHaveLength(1);
		// one who asks after that gets a reading of their own
		const c = new AbortController();
		const third = failure(samples.file("my.hang", c.signal));
		await until("next worker", () => started().length === 2);
		c.abort();
		expect(await third).toBe("canceled");
	}, 30_000);

	test("a closed page's request ends its reading", async () => {
		const { samples, started } = lane("closed", ["hang"]);
		const server = Bun.serve({
			port: 0,
			idleTimeout: 0,
			fetch: async (req) =>
				(await voicePresetSampleRoute(
					req,
					new URL(req.url).pathname.split("/").filter(Boolean),
					samples,
				)) ?? new Response(null, { status: 404 }),
		});
		try {
			const page = new AbortController();
			const got = fetch(new URL(url("my.hang"), server.url), {
				signal: page.signal,
			}).catch(() => "gone");
			const pid = await until("worker", () => started()[0]);
			page.abort();
			expect(await got).toBe("gone");
			await until("worker gone", () => !alive(pid));
		} finally {
			await server.stop(true);
		}
	}, 30_000);

	test("a reading that takes longer than the limit is stopped, and the next one runs", async () => {
		const { samples, started } = lane("limit", ["hang", "quick"], 400);
		const hung = failure(samples.file("my.hang"));
		const pid = await until("worker", () => started()[0]);
		expect(await hung).toBe("sample_timeout");
		await until("worker gone", () => !alive(pid));
		expect(existsSync(await samples.file("my.quick"))).toBe(true);
	}, 30_000);

	test("the daemon's stop ends the running reading and starts no other", async () => {
		const { samples, started } = lane("stop", ["hang", "quick"]);
		const running = failure(samples.file("my.hang"));
		const queued = failure(samples.file("my.quick"));
		const pid = await until("worker", () => started()[0]);
		samples.stop();
		expect(await running).toBe("canceled");
		expect(await queued).toBe("canceled");
		await until("worker gone", () => !alive(pid));
		expect(await failure(samples.file("my.quick"))).toBe("canceled");
		expect(started()).toHaveLength(1);
	}, 30_000);
});
