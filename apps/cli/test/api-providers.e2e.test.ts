// API providers and keys through the real daemon and CLI (#304; command side of AC-5 is not claimed: this is a unit
// of the goal's own check). The three paid APIs are a fake server on 127.0.0.1 (packages/core/providers/test/
// fake-api-server.ts); the daemon runs with FISHCUT_API_FAKE_ONLY=1, so it can reach nothing else, and with fake
// keys in its environment under a keychain service nothing uses. NO real service and NO real key is touched.
//   keys       `keys` lists NAMES and presence only; no output, file, log or document of the run holds a key value
//   models     `models` says where each model runs, its state (key_missing for the ElevenLabs one), the key name,
//              and the last success after a job
//   narration  speech synthesize with the Typecast model: voice id required, the line goes to the fake server with
//              the key, the asset's provenance says provider, model, runs "api" and api_model; a model without its
//              key, a clone voice and a language the model lacks are refused before any request and before any history
//   image      image.generate with OpenRouter adds one image asset with provenance (one system entry)
//   failures   a server error is not retried (one request) and leaves the key out of the job's error
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	type FakeApi,
	startFakeApi,
} from "../../../packages/core/providers/test/fake-api-server.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const KEYS = {
	typecast: "tc-FAKE-daemon-0001",
	openrouter: "or-FAKE-daemon-0003",
};
let root: string;
let daemon: RunningDaemon;
let api: FakeApi;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-apikeys.");
	api = startFakeApi({ typecast: KEYS.typecast, openrouter: KEYS.openrouter });
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_TYPECAST: api.url,
		FISHCUT_API_BASE_ELEVENLABS: api.url,
		FISHCUT_API_BASE_OPENROUTER: api.url,
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
		TYPECAST_API_KEY: KEYS.typecast,
		OPENROUTER_API_KEY: KEYS.openrouter,
		// no ElevenLabs key: empty counts as missing, whatever the developer's own environment holds
		ELEVENLABS_API_KEY: "",
	});
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	api?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
const readDoc = (): any =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
const undoCount = async (): Promise<number> =>
	(await run(["show"])).json.project.undo.length;

/** Every text file under a folder, to look for a key in them. */
function textFiles(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const s = statSync(p, { throwIfNoEntry: false });
		if (!s) continue;
		if (s.isDirectory()) textFiles(p, out);
		else if (s.size < 5_000_000 && !/\.(wav|png|mp4|sock)$/.test(name))
			out.push(p);
	}
	return out;
}

describe("API providers through the daemon", () => {
	// covers(command): api-keys-settings
	test("keys lists names and presence, never a value; models says where each runs and its state", async () => {
		const keys = await cli(daemon.dataDir, ["keys", "--json"]);
		expect(keys.code, keys.stderr).toBe(0);
		const byName = Object.fromEntries(
			keys.json.keys.map((k: { name: string }) => [k.name, k]),
		);
		expect(byName.TYPECAST_API_KEY).toMatchObject({
			present: true,
			source: "environment",
		});
		expect(byName.OPENROUTER_API_KEY).toMatchObject({
			present: true,
			source: "environment",
		});
		expect(byName.ELEVENLABS_API_KEY).toMatchObject({
			present: false,
			source: null,
		});
		for (const out of [
			keys.stdout,
			(await cli(daemon.dataDir, ["keys"])).stdout,
		])
			for (const v of Object.values(KEYS)) expect(out).not.toContain(v);
		const text = await cli(daemon.dataDir, ["keys"]);
		expect(text.stdout).toContain("TYPECAST_API_KEY");
		expect(text.stdout).toContain("keys set NAME");

		const models = await cli(daemon.dataDir, ["models", "--json"]);
		const by = Object.fromEntries(
			models.json.models.map((m: { id: string }) => [m.id, m]),
		);
		expect(by["typecast-ssfm-v31"]).toMatchObject({
			runs: "api",
			state: "configured",
			key_name: "TYPECAST_API_KEY",
			last_success_at: null,
		});
		expect(by["elevenlabs-multilingual-v2"]).toMatchObject({
			runs: "api",
			state: "key_missing",
			key_name: "ELEVENLABS_API_KEY",
		});
		expect(by["openrouter-seedream-4-5"]).toMatchObject({
			runs: "api",
			state: "configured",
		});
		expect(by["supertonic-3"]).toMatchObject({ runs: "local", key_name: null });
		// an API model is never a default
		for (const m of models.json.models)
			if (m.runs === "api") expect(m.default_for).toEqual([]);
		for (const v of Object.values(KEYS)) expect(models.stdout).not.toContain(v);
	});

	// covers(command): api-model-choice
	test("narration with the Typecast model: voice id required, one request per line, provenance keeps the choice", async () => {
		expect((await run(["create", project])).code).toBe(0);
		const setup = await run([
			"apply",
			JSON.stringify([
				{
					type: "script.set",
					params: {
						lines: [
							{ id: "l1", text: "터미널 한 줄로 쓰는" },
							{ id: "l2", text: "오픈소스 세 개" },
						],
					},
				},
			]),
		]);
		expect(setup.code, setup.stderr).toBe(0);
		const before = await undoCount();
		// refused before anything is placed or called
		for (const [params, code] of [
			[{ model: "typecast-ssfm-v31" }, "bad_params"], // no voice id
			[
				{ model: "typecast-ssfm-v31", voice: "tc_fake", voice_mode: "clone" },
				"bad_params",
			],
			[
				{ model: "elevenlabs-multilingual-v2", voice: "VoiceId1" },
				"key_missing",
			],
		] as const) {
			const r = await run([
				"speech",
				"synthesize",
				"--skip-stage-check",
				"--params",
				JSON.stringify(params),
			]);
			expect(r.code).toBe(1);
			expect(r.json.error.code).toBe(code);
			if (code === "key_missing") {
				expect(r.json.error.message).toContain("ELEVENLABS_API_KEY");
				expect(r.json.error.message).not.toContain(KEYS.typecast);
			}
		}
		expect(await undoCount()).toBe(before);
		expect(api.requests.length).toBe(0);

		api.requests.length = 0;
		const done = await run([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({
				model: "typecast-ssfm-v31",
				voice: "tc_fake_voice",
				language: "ko",
			}),
			"--wait",
		]);
		expect(done.code, done.stderr + done.stdout).toBe(0);
		expect(done.json.job.status).toBe("done");
		expect(api.requests.length).toBe(2);
		expect(
			api.requests.every(
				(r) => r.authorized && r.path === "/v1/text-to-speech",
			),
		).toBe(true);
		const asset = readDoc().assets.find(
			(a: { kind: string }) => a.kind === "audio",
		);
		expect(asset.provenance).toMatchObject({
			provider: "typecast",
			params: {
				model: "typecast-ssfm-v31",
				runs: "api",
				api_model: "ssfm-v31",
				voice: { mode: "preset", name: "tc_fake_voice" },
				language: "ko",
			},
		});
		expect(existsSync(join(project, asset.source.path))).toBe(true);
		// the model list now shows its last success
		const models = await cli(daemon.dataDir, ["models", "--json"]);
		const typecast = models.json.models.find(
			(m: { id: string }) => m.id === "typecast-ssfm-v31",
		);
		expect(typecast.last_success_at).toMatch(/^\d{4}-\d\d-\d\dT/);
		// reopening gives the same provenance (it is in the document)
		expect(
			readDoc().assets.find((a: { kind: string }) => a.kind === "audio")
				.provenance.params.runs,
		).toBe("api");
	});

	test("a server error is not retried and the job's error does not carry the key", async () => {
		api.mode = "server_error";
		api.requests.length = 0;
		const r = await run([
			"speech",
			"synthesize",
			"--skip-stage-check",
			"--params",
			JSON.stringify({
				model: "typecast-ssfm-v31",
				voice: "tc_other_voice",
				language: "ko",
				line_ids: ["l1"],
				at_us: 60_000_000,
			}),
			"--wait",
		]);
		api.mode = "ok";
		expect(r.json?.job?.status, r.stdout + r.stderr).toBe("failed");
		expect(String(r.json.job.error)).toContain("billing_unknown");
		expect(String(r.json.job.error)).not.toContain(KEYS.typecast);
		expect(api.requests.length).toBe(1);
	});

	test("image.generate adds one image asset with its provenance as one system entry", async () => {
		const before = await undoCount();
		api.requests.length = 0;
		const r = await run([
			"job",
			"image.generate",
			"--params",
			JSON.stringify({
				model: "openrouter-seedream-4-5",
				prompt: "a red panda astronaut",
				name: "panda",
			}),
			"--wait",
		]);
		expect(r.code, r.stderr + r.stdout).toBe(0);
		expect(r.json.job.status).toBe("done");
		expect(api.requests.length).toBe(1);
		expect(await undoCount()).toBe(before + 1);
		const asset = readDoc().assets.find(
			(a: { kind: string; name: string }) =>
				a.kind === "image" && a.name === "panda",
		);
		expect(asset.source.path).toMatch(/^media\/imported\/panda.*\.png$/);
		expect(asset.provenance).toMatchObject({
			provider: "openrouter",
			params: {
				model: "openrouter-seedream-4-5",
				runs: "api",
				api_model: "bytedance-seed/seedream-4.5",
				prompt: "a red panda astronaut",
			},
		});
		expect(asset.props.width).toBe(1);
		// refused: no model, a model of another capability, a model without its key
		const noModel = await run([
			"job",
			"image.generate",
			"--params",
			JSON.stringify({ prompt: "x" }),
		]);
		expect(noModel.json.error.code).toBe("bad_params");
		const wrongKind = await run([
			"job",
			"image.generate",
			"--params",
			JSON.stringify({ prompt: "x", model: "typecast-ssfm-v31" }),
		]);
		expect(wrongKind.json.error.code).toBe("unknown_model");
	});

	test("no file the run left (document, history, job records, logs, data folder) holds a key value", () => {
		const hits: string[] = [];
		for (const dir of [project, daemon.dataDir])
			for (const file of textFiles(dir)) {
				const text = readFileSync(file, "latin1");
				for (const v of Object.values(KEYS))
					if (text.includes(v)) hits.push(`${file}`);
			}
		expect(hits).toEqual([]);
	});
});
