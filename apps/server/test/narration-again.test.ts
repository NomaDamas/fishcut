// A narration asked for where one already is (#2807): made, or started and stopped before it ended. The screen sends that
// segment's id and it is made again in place; the CLI and an agent that leave the id out are told the command that has it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	useHub,
	writeModel,
} from "../../../packages/core/providers/test/fake-hf.ts";
import { Daemon } from "../src/daemon.ts";

const root = mkdtempSync("/tmp/fc-again-");
const hub = join(root, "hub");
const leaveHub = useHub(hub);
let daemon: Daemon;
// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
async function call(path: string, body?: unknown): Promise<any> {
	const res = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: res.status, body: await res.json() };
}
/** A project with a two-line script and one audio track, holding `segments` (audio assets of this test's own). */
async function project(name: string, assets: object[] = []): Promise<string> {
	const { id } = (
		await call("/api/projects/open", {
			path: join(root, name),
			create: true,
			name,
		})
	).body.project;
	const made = await call(`/api/projects/${id}/apply`, {
		commands: [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "첫 번째 줄입니다" },
						{ id: "l2", text: "두 번째 줄입니다" },
					],
				},
			},
			{ type: "track.add", params: { id: "trk", type: "audio", name: "N" } },
			...assets.map((asset, i) => ({
				type: "segment.add",
				params: {
					track_id: "trk",
					id: `seg_${i}`,
					asset: {
						kind: "audio",
						name: "a",
						source: {
							root: "project",
							path: `media/${i}.wav`,
							sha256: "a".repeat(64),
						},
						props: { duration_us: 3_000_000 },
						...asset,
					},
					at_us: i * 3_000_000,
					duration_us: 3_000_000,
				},
			})),
		],
		label: "setup",
	});
	expect(made).toMatchObject({ status: 200 });
	return id;
}
const speak = (id: string, params: object = {}) =>
	call(`/api/projects/${id}/jobs`, {
		type: "speech.synthesize",
		params: { language: "ko", ...params },
	});
const said = (segment: string) => ({
	status: 409,
	body: {
		error: {
			code: "narration_exists",
			details: { segment_id: segment },
		},
	},
});
/** The params of the command the refusal names. */
const named = (answer: { body: { error: { next_argv: string[] } } }) => {
	const argv = answer.body.error.next_argv;
	expect(argv.join(" ")).toContain(" speech synthesize --params ");
	return JSON.parse(argv[argv.indexOf("--params") + 1] ?? "");
};

beforeAll(async () => {
	mkdirSync(hub);
	await writeModel(hub, "supertonic-3");
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
});
afterAll(async () => {
	await daemon.stop();
	leaveHub();
	rmSync(root, { recursive: true, force: true });
});

test("a narration that did not finish is made again with the command the refusal names", async () => {
	const id = await project("failed");
	// `fit` has no clip to place here: the job fails and leaves its placeholder
	const first = await speak(id, { from: "fit" });
	expect(first.status).toBe(200);
	const ended = (await call(`/api/jobs/${first.body.job.id}?wait=20`)).body.job;
	expect(ended.status).toBe("failed");
	const [left] = (await call(`/api/projects/${id}`)).body.doc.tracks.find(
		(t: { id: string }) => t.id === "trk",
	).segments;

	const again = await speak(id, { from: "fit", rate: 7 });
	expect(again).toMatchObject(said(left.id));
	expect(named(again)).toEqual({
		language: "ko",
		from: "fit",
		rate: 7,
		segment_id: left.id,
	});
	expect((await speak(id, named(again))).status).toBe(200);
});

test("a finished narration in the way is named, another sound or a free place is not", async () => {
	const narration = {
		provenance: {
			provider: "supertonic",
			recipe_hash: "b".repeat(64),
			params: { line_ids: ["l1", "l2"] },
		},
	};
	const id = await project("made", [narration]);
	expect(await speak(id, { from: "fit" })).toMatchObject(said("seg_0"));
	expect((await speak(id, { from: "fit", at_us: 3_000_000 })).status).toBe(200);

	const music = await speak(await project("music", [{}]), { from: "fit" });
	expect(music).toMatchObject({
		status: 422,
		body: { error: { code: "batch_rejected" } },
	});
});
