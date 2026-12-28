// The first narration of a machine without the voice model (#1666): the model list says `missing`, and a job that would
// call the model is refused before it places anything, with the command that fetches the files. The daemon is the real
// one with the default providers; the model cache is a folder of this test's own.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES, createDefaultProviders } from "@fishcut/core/providers";
import {
	useHub,
	writeModel,
} from "../../../packages/core/providers/test/fake-hf.ts";
import { Daemon } from "../src/daemon.ts";
import { pickModel } from "../src/job-params.ts";

const root = mkdtempSync("/tmp/fc-missing-");
const hub = join(root, "hub");
const leaveHub = useHub(hub);
let daemon: Daemon;
let projectId: string;
// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
async function call(path: string, body?: unknown): Promise<any> {
	const res = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: res.status, body: await res.json() };
}
const start = (type: string, params: object) =>
	call(`/api/projects/${projectId}/jobs`, { type, params });
const project = async () => (await call(`/api/projects/${projectId}`)).body;

beforeAll(async () => {
	mkdirSync(hub);
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectId = (
		await call("/api/projects/open", {
			path: join(root, "project"),
			create: true,
			name: "missing",
		})
	).body.project.id;
	const set = await call(`/api/projects/${projectId}/apply`, {
		commands: [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "첫 번째 줄입니다" },
						{ id: "l2", text: "다른 사람이 읽습니다", speaker: "guest" },
					],
				},
			},
		],
		label: "script",
	});
	expect(set.status).toBe(200);
});
afterAll(async () => {
	await daemon.stop();
	leaveHub();
	rmSync(root, { recursive: true, force: true });
});

const refusal = (model: string, provider: string) => ({
	status: 400,
	body: {
		ok: false,
		error: {
			code: "model_missing",
			retryable: false,
			next_command: expect.stringMatching(
				new RegExp(`models download ${RegExp.escape(model)} --wait$`),
			),
			details: { model, provider },
		},
	},
});

test("each job that reads a line is refused before anything is placed, naming the model to fetch", async () => {
	const rows = (await call("/api/models?capability=text_to_speech")).body
		.models as { id: string; state: string }[];
	expect(rows.find((m) => m.id === "supertonic-3")?.state).toBe("missing");
	const was = await project();
	const jobs = async () =>
		(await call(`/api/projects/${projectId}/jobs`)).body.jobs.length;
	expect(await jobs()).toBe(0);
	const said = refusal("supertonic-3", "supertonic");
	expect(await start("speech.synthesize", { language: "ko" })).toMatchObject(
		said,
	);
	expect(await start("speech.sample", { language: "ko" })).toMatchObject(said);
	expect(
		await call("/api/voice-presets/ko-supertonic-m1/sample"),
	).toMatchObject(said);
	expect(
		await start("speech.generate", { text: "안녕", model: "supertonic-3" }),
	).toMatchObject(said);
	const is = await project();
	expect(is.project.revision).toBe(was.project.revision);
	expect(is.doc.assets).toEqual(was.doc.assets);
	expect(await jobs()).toBe(0);
});

test("a speaker's own model is looked at too, and only for the lines read", async () => {
	await writeModel(hub, "supertonic-3");
	const speakers = {
		guest: { model: "qwen3-tts-customvoice-1.7b", voice: "sohee" },
	};
	expect(
		await start("speech.synthesize", { language: "ko", speakers }),
	).toMatchObject(refusal("qwen3-tts-customvoice-1.7b", "mlx-qwen3-tts"));
	// `fit` puts the clips made before in place again and calls no model: the job tells what it lacks itself
	const fit = await start("speech.synthesize", {
		language: "ko",
		speakers,
		line_ids: ["l2"],
		from: "fit",
	});
	expect(fit.status).toBe(200);
	const ended = (await call(`/api/jobs/${fit.body.job.id}?wait=20`)).body.job;
	expect(ended.status).toBe("failed");
	expect(ended.error).toContain("cache_miss");
}, 30000);

test("a job of another capability is refused the same way", () => {
	expect(() =>
		pickModel(
			createDefaultProviders(),
			CAPABILITIES.referenceSeparation,
			undefined,
			"auto",
		),
	).toThrow(
		expect.objectContaining({
			status: 400,
			body: expect.objectContaining({
				code: "model_missing",
				details: { model: "htdemucs", provider: "demucs" },
			}),
		}),
	);
});
