// 게시 예약 in the daemon (#1596) with a fake clock, a stand-in for the upload job and an in-memory token vault: no real
// upload, no real service, no real keychain, no real caffeinate. The approval is the real one (Publisher.review/upload on a
// real file), so "the file or the words changed" is the real refusal, with zero requests to the service.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	EXPORT_RECORDS,
	ensureOutputDirectory,
	projectOutputFolder,
} from "@fishcut/core/protocol/output-folder";
import {
	MemoryVault,
	Publisher,
	type PublishRecord,
	type PublishSchedule,
	SCHEDULE_ENDED,
	SCHEDULE_LATE_MS,
	saveCredentials,
	TIKTOK_DIRECT_SCOPES,
	tokenAccount,
} from "@fishcut/core/publishing";
import {
	CANARY,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import { JobQueue } from "../src/jobs.ts";
import { Project } from "../src/project.ts";
import { PostPictures } from "../src/publishing/post-pictures.ts";
import {
	caffeinateHold,
	PublishScheduler,
	type RunOutcome,
	type SleepHold,
} from "../src/publishing/publish-schedule.ts";
import {
	publishFile,
	publishJobTypes,
	publishWorkerParams,
} from "../src/publishing/publishing.ts";
import { requestOf } from "../src/publishing/publishing-work.ts";
import { type RouteContext, route } from "../src/routes.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const T0 = Date.parse("2026-11-21T00:00:00Z");
const WHEN = new Date(T0 + 3_600_000).toISOString();

interface World {
	data: string;
	projectDir: string;
	project: Project;
	publisher: Publisher;
	requests: string[];
	clock: { t: number };
	runs: PublishSchedule[];
	outcome: () => Promise<RunOutcome>;
	hold: SleepHold & { log: string[] };
	scheduler: PublishScheduler;
	restart(): PublishScheduler;
	/** What the real worker would do: re-validate the approval against the file as it is now, then (no network) stop. */
	realRun: (s: PublishSchedule) => Promise<RunOutcome>;
}

function fakeHold(): SleepHold & { log: string[] } {
	const log: string[] = [];
	let on = false;
	return {
		log,
		get held() {
			return on;
		},
		acquire() {
			if (!on) log.push("acquire");
			on = true;
		},
		release() {
			if (on) log.push("release");
			on = false;
		},
	};
}

const record = (
	id: string,
	extra: Partial<PublishRecord> = {},
): PublishRecord => ({
	id,
	project: "/p",
	channelId: "yt",
	platform: "youtube",
	filename: "short.mp4",
	sha256: "s",
	bytes: 1,
	title: "T",
	privacy: "private",
	status: "complete",
	approval: "a",
	createdAt: new Date(T0).toISOString(),
	...extra,
});

function exportRecord(path: string, bytes: number): string {
	return JSON.stringify({
		path,
		bytes,
		document_hash: "a".repeat(64),
		created_at: new Date().toISOString(),
	});
}

function world(): World {
	const root = mkdtempSync(join(tmpdir(), "fishcut-schedule-"));
	dirs.push(root);
	const data = join(root, "data", "publishing");
	const projectDir = join(root, "short");
	const vault = new MemoryVault();
	const requests: string[] = [];
	const publisherOf = () =>
		new Publisher({
			dir: data,
			vault,
			fetch: Object.assign(
				async (url: URL | RequestInfo) => {
					requests.push(String(url));
					throw new Error("no network in this test");
				},
				{ preconnect: () => {} },
			) as unknown as typeof fetch,
		});
	const publisher = publisherOf();
	publisher.store.saveChannel({
		id: "yt",
		platform: "youtube",
		name: "Main",
		createdAt: new Date(T0).toISOString(),
	});
	vault.set(
		tokenAccount("yt"),
		JSON.stringify({ platform: "youtube", channelId: "yt", refreshToken: "x" }),
	);
	const project = Project.open(
		projectDir,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		{ create: true, name: "short" },
	);
	mkdirSync(join(projectDir, "exports"), { recursive: true });
	const first = "first render";
	writeFileSync(join(projectDir, "exports", "short.mp4"), first);
	const log = join(projectDir, EXPORT_RECORDS);
	mkdirSync(dirname(log), { recursive: true });
	writeFileSync(
		log,
		exportRecord("exports/short.mp4", Buffer.byteLength(first)),
	);
	const w: World = {
		data,
		projectDir,
		project,
		publisher,
		requests,
		clock: { t: T0 },
		runs: [],
		outcome: async () => ({ kind: "done", record: record("pub_1") }),
		hold: fakeHold(),
		scheduler: undefined as unknown as PublishScheduler,
		restart: () => {
			w.scheduler.stop();
			const again = new PublishScheduler({
				publisher: publisherOf(),
				run: async (s) => {
					w.runs.push(s);
					return w.outcome();
				},
				hold: w.hold,
				now: () => w.clock.t,
			});
			w.scheduler = again;
			return again;
		},
		realRun: async (s) => {
			const p = publisherOf();
			try {
				const worker = publishWorkerParams(project, s.params, p, true);
				const { request, file } = requestOf(p, worker);
				const r = await p.upload(request, file, s.approval, {
					project: projectDir,
				});
				return { kind: "done", record: r };
			} catch (error) {
				const e = error as {
					code?: string;
					message?: string;
					body?: { code?: string };
				};
				return {
					kind: "failed",
					error: `${e.code ?? e.body?.code ?? "unexpected"}: ${e.message}`,
				};
			}
		},
	};
	w.scheduler = new PublishScheduler({
		publisher,
		run: async (s) => {
			w.runs.push(s);
			return w.outcome();
		},
		hold: w.hold,
		now: () => w.clock.t,
	});
	return w;
}

const params = (extra: Record<string, unknown> = {}) =>
	({ channel: "Main", title: "T", description: "D", ...extra }) as never;

/** The approval hash `publish review` would print for these params now. */
async function approvalOf(w: World, p: Record<string, unknown> = {}) {
	const worker = publishWorkerParams(w.project, params(p), w.publisher, false);
	const { request, file } = requestOf(w.publisher, worker);
	return (await w.publisher.review(request, file)).review.hash;
}

/**
 * The schedule once its upload has ended. After 10 s it is returned as it stands, so a failure shows the status it was left
 * in. Only for a send that should happen: where nothing should, the status is already true and this would check nothing.
 */
async function ended(w: World, id: string): Promise<PublishSchedule> {
	const deadline = Date.now() + 10_000;
	for (;;) {
		const s = w.publisher.schedules.get(id) as PublishSchedule;
		if (SCHEDULE_ENDED.includes(s.status) || Date.now() > deadline) return s;
		await Bun.sleep(5);
	}
}

let w: World;
beforeEach(() => {
	w = world();
});

test.each([false, true])(
	"a completed upload receipt survives closing its project (reopen: %s)",
	async (reopen) => {
		const w = world();
		// The worker acknowledges a synthetic external effect. Only the queue and the publishing job definition are real.
		const receipt = {
			record: record("completed-while-closed", { project: w.projectDir }),
		};
		const worker = join(w.data, "upload-worker.ts");
		writeFileSync(
			worker,
			`await Bun.stdin.text(); console.log(JSON.stringify({event: "result", result: ${JSON.stringify(receipt)}}));`,
		);
		const queue = new JobQueue(
			w.data,
			() => {},
			1,
			publishJobTypes(w.publisher),
			worker,
		);
		let opened: Project | undefined = w.project;
		const getProject = () => {
			if (!opened) throw new Error("project no longer open");
			return opened;
		};
		try {
			const job = queue.submit(
				w.project,
				"publish.upload",
				{
					channel: "yt",
					file: "exports/short.mp4",
					approval: "a".repeat(64),
				},
				getProject,
			);
			w.project.close();
			opened = reopen
				? Project.open(w.projectDir, w.project.runner)
				: undefined;
			const done = await queue.wait(job.id);
			expect(done.status).toBe("done");
			expect<unknown>(done.result).toEqual(receipt);
			expect(w.requests).toEqual([]);
		} finally {
			queue.stop();
			opened?.close();
			w.scheduler.stop();
		}
	},
);

test.each(["complete", "uncertain", "failed", "missing", "unrelated"] as const)(
	"late cancel of a closed project's upload reports only its confirmed record (%s)",
	async (outcome) => {
		const upload = publishJobTypes(w.publisher).find(
			(type) => type.type === "publish.upload",
		);
		if (!upload) throw Error("missing publish.upload");
		const approval = "a".repeat(64);
		const receipt =
			outcome === "missing"
				? {}
				: {
						record: record("pub_test", {
							approval,
							project: w.project.dir,
							channelId: outcome === "unrelated" ? "another" : "yt",
							status: outcome === "unrelated" ? "complete" : outcome,
							postId: "synthetic-post",
						}),
						pinned_comment: null,
					};
		const started = join(w.data, "started");
		const queue = new JobQueue(
			w.data,
			(job) => {
				if (job.status === "running" && job.message === "result awaiting exit")
					queue.cancel(job.id);
			},
			1,
			[
				{
					...upload,
					prepare(project, params, request) {
						const prepared = upload.prepare(project, params, request);
						return {
							...prepared,
							worker: {
								...prepared.worker,
								started_file: started,
								result: receipt as unknown as Json,
							},
						};
					},
				},
			],
			join(import.meta.dir, "fixtures/late-result-worker.ts"),
		);
		try {
			const job = queue.submit(
				w.project,
				upload.type,
				{
					channel: "yt",
					file: "exports/short.mp4",
					approval,
				},
				() => {
					throw Error("closed");
				},
			);
			w.project.close();
			const done = await queue.wait(job.id);
			expect(done.status).toBe(outcome === "complete" ? "done" : "canceled");
			expect(done.result).toEqual(
				outcome === "complete" ? (receipt as unknown as Json) : null,
			);
			expect(queue.cancel(job.id).status).toBe(done.status);
			expect(readFileSync(started, "utf8")).toBe("publish.upload\n");
			expect(w.requests).toEqual([]);
		} finally {
			queue.stop();
			w.scheduler.stop();
		}
	},
);

describe("create: the approval is checked now, exactly as an upload checks it", () => {
	test("TikTok Direct Post and inbox: a revoked grant or changed creator settings fail before any schedule is saved (#1884)", async () => {
		const granted = TIKTOK_DIRECT_SCOPES.join(",");
		const fake = startFakePlatforms({ ttScopes: granted });
		const publisher = new Publisher({
			dir: w.data,
			vault: new MemoryVault(),
			probeDuration: async () => 10,
			env: {
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_API_BASE_TIKTOK: fake.url,
				FISHCUT_TIKTOK_CLIENT_KEY: "test-client",
				FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
			} as NodeJS.ProcessEnv,
		});
		const scheduler = new PublishScheduler({
			publisher,
			run: w.realRun,
			hold: w.hold,
			now: () => w.clock.t,
		});
		try {
			publisher.store.saveChannel({
				id: "tt",
				platform: "tiktok",
				name: "TikTok",
				createdAt: new Date(T0).toISOString(),
			});
			saveCredentials(publisher.vault, "tt", {
				platform: "tiktok",
				channelId: "tt-open-1",
				refreshToken: CANARY.ttRefresh1,
				app: "own",
			});
			const settings = {
				channel: "tt",
				tiktok_mode: "direct",
				tiktok_privacy: "PUBLIC_TO_EVERYONE",
				tiktok_consent: true,
				allow_comment: true,
			};
			const approval = await approvalOf({ ...w, publisher }, settings);
			const ctx = {
				projects: { get: () => w.project },
				jobs: { dataDir: w.data },
				schedules: scheduler,
				publishing: publisher,
				postPictures: new PostPictures(w.data, {
					request: () => ({ state: "unavailable" }),
				}),
			} as unknown as RouteContext;
			const create = () =>
				route(
					new Request(
						`http://localhost/api/projects/${w.project.id}/publishing/schedules`,
						{
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								params: params({ ...settings, approval }),
								at: WHEN,
							}),
						},
					),
					ctx,
					true,
				);
			fake.modes.ttScopes = "user.info.basic,video.upload";
			const missing = await create();
			expect(missing.status).toBe(400);
			const body = await missing.json();
			expect(body).toMatchObject({
				ok: false,
				error: {
					code: "scope_missing",
					message: expect.stringContaining("video.publish"),
					retryable: false,
				},
			});
			for (const token of Object.values(CANARY))
				expect(JSON.stringify(body)).not.toContain(token);
			const draft = { channel: "tt", tiktok_mode: "inbox" };
			const draftApproval = await approvalOf({ ...w, publisher }, draft);
			fake.modes.ttScopes = "user.info.basic,video.publish";
			await expect(
				scheduler.create(
					w.project,
					params({ ...draft, approval: draftApproval }),
					WHEN,
				),
			).rejects.toMatchObject({
				body: {
					code: "scope_missing",
					message: expect.stringContaining("video.upload"),
				},
			});
			fake.modes.ttScopes = granted;
			fake.modes.ttCreator = { comment_disabled: true };
			const changed = await create();
			expect(changed.status).toBe(400);
			expect(await changed.json()).toMatchObject({
				ok: false,
				error: { code: "bad_params" },
			});
			expect(scheduler.list()).toEqual([]);
			expect(w.hold.held).toBe(false);
			expect(fake.state.ttInits).toEqual([]);
			expect(publisher.store.records()).toEqual([]);
			fake.modes.ttCreator = {};
			const accepted = await create();
			expect(accepted.status).toBe(200);
			expect(await accepted.json()).toMatchObject({
				ok: true,
				schedule: { status: "scheduled", platform: "tiktok", approval },
			});
			expect(fake.state.ttInits).toEqual([]);
		} finally {
			scheduler.stop();
			fake.stop();
		}
	});

	test("the right hash is kept, the file pinned to the reviewed one", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		expect(s).toMatchObject({
			status: "scheduled",
			at: WHEN,
			channelId: "yt",
			platform: "youtube",
			title: "T",
			approval,
		});
		expect(s.params.file).toBe("exports/short.mp4");
		expect(s.params.channel).toBe("yt");
		expect(w.publisher.schedules.get(s.id)?.status).toBe("scheduled");
		expect(w.hold.held).toBe(true);
		expect(w.requests).toEqual([]);
	});

	test.each([0, 1, SCHEDULE_LATE_MS + 1])(
		"refuses a time reached during review (late by %i ms)",
		async (late) => {
			const approval = await approvalOf(w);
			const pending = w.scheduler.create(w.project, params({ approval }), WHEN);
			// create is now waiting for the file hash or the service's settings.
			w.clock.t = Date.parse(WHEN) + late;
			await expect(pending).rejects.toMatchObject({
				body: { code: "bad_params" },
			});
			w.scheduler.tick();
			expect(w.runs).toEqual([]);
			expect(w.scheduler.list()).toEqual([]);
			expect(w.hold.held).toBe(false);
		},
	);

	test.each(["disconnect", "reconnect", "replace", "defaults"])(
		"refuses a channel changed during review (%s)",
		async (change) => {
			const approval = await approvalOf(w);
			const store = w.publisher.store;
			const channel = store.channel("yt");
			if (!channel) throw new Error("missing channel");
			const pending = w.scheduler.create(w.project, params({ approval }), WHEN);
			if (change === "disconnect") store.removeChannel(channel.id);
			else if (change === "reconnect")
				store.saveChannel({
					...channel,
					connectedAt: new Date(T0 + 1).toISOString(),
				});
			else if (change === "replace")
				store.saveChannel({
					...channel,
					account: { id: "other", title: "Other" },
				});
			else
				store.saveChannel({
					...channel,
					defaults: { description: "Changed during review" },
				});
			await expect(pending).rejects.toMatchObject({
				body: { code: "approval_mismatch" },
			});
			expect(w.scheduler.list()).toEqual([]);
			expect(w.hold.held).toBe(false);
		},
	);

	test("REST schedules persist explicit ISO instants independently of the local clock", async () => {
		const approval = await approvalOf(w);
		for (const [at, expected] of [
			["2030-12-31T24:00:00Z", "2031-01-01T00:00:00.000Z"],
			["2030-09-01t10:00:00z", "2030-09-01T10:00:00.000Z"],
			["2032-02-29t24:00:00.0000+0900", "2032-02-29T15:00:00.000Z"],
			["2030-09-01T10:00:00.123456789012-08:30", "2030-09-01T18:30:00.123Z"],
			["+010000-01-01T00:00:00Z", "+010000-01-01T00:00:00.000Z"],
		] as const) {
			const scheduled = await w.scheduler.create(
				w.project,
				params({ approval }),
				at,
			);
			expect(w.publisher.schedules.get(scheduled.id)?.at).toBe(expected);
			w.scheduler.cancel(scheduled.id);
		}
		expect(w.requests).toEqual([]);
	});

	test("invalid calendar dates, end-of-day times and nonexistent local times never create a schedule", async () => {
		const approval = await approvalOf(w);
		const originalTZ = process.env.TZ;
		try {
			process.env.TZ = "America/New_York";
			for (const at of [
				"2030-02-29T10:00Z",
				"2030-04-31T24:00Z",
				"2030-09-01T24:01Z",
				"2030-09-01T24:00:00.000001Z",
				"2030-09-01T25:00Z",
				"2030-09-01T10:00+24:00",
				"2027-03-14 02:30",
			]) {
				await expect(
					w.scheduler.create(w.project, params({ approval }), at),
				).rejects.toMatchObject({ status: 400, body: { code: "bad_params" } });
			}
			expect(w.publisher.schedules.list()).toHaveLength(0);
			const scheduled = await w.scheduler.create(
				w.project,
				params({ approval }),
				"2027-03-14T02:30:00-05:00",
			);
			expect(scheduled.at).toBe("2027-03-14T07:30:00.000Z");
			expect(w.requests).toEqual([]);
		} finally {
			if (originalTZ === undefined) delete process.env.TZ;
			else process.env.TZ = originalTZ;
		}
	});

	// d1f7f582c, 1132cb1bc: the persisted representation depends on the reviewed output location.
	test.each(["project", "flat", "renders"] as const)(
		"a scheduled %s render resolves to its original bytes after restart and a later export",
		async (location) => {
			const previous = process.env.FISHCUT_OUTPUT_DIR;
			try {
				const output = join(dirname(w.projectDir), "results");
				process.env.FISHCUT_OUTPUT_DIR = output;
				const current = ensureOutputDirectory(
					projectOutputFolder(w.projectDir),
				);
				const folder =
					location === "project"
						? join(w.projectDir, "exports")
						: location === "flat"
							? join(output, basename(w.projectDir))
							: current;
				mkdirSync(folder, { recursive: true });
				const name = "approved.mp4";
				const bytes = `approved bytes for ${location}`;
				const file = join(realpathSync(folder), name);
				writeFileSync(file, bytes);
				utimesSync(file, 2, 2);
				const rel = `exports/${name}`;
				const select = location === "project" ? { file: rel } : {};
				writeFileSync(
					join(w.projectDir, EXPORT_RECORDS),
					exportRecord(
						location === "project" ? rel : file,
						Buffer.byteLength(bytes),
					),
				);
				const approval = await approvalOf(w, select);
				const scheduled = await w.scheduler.create(
					w.project,
					params({ ...select, approval }),
					WHEN,
				);
				if (location === "renders")
					expect(scheduled.params.result_file).toEqual({
						folder: "renders",
						name,
					});
				else
					expect(scheduled.params.file).toBe(location === "flat" ? file : rel);
				const next = join(current, "later.mp4");
				writeFileSync(next, "different export");
				utimesSync(next, 3, 3);
				const reopened = new Publisher({
					dir: w.data,
					vault: new MemoryVault(),
				});
				const saved = reopened.schedules.get(scheduled.id);
				if (!saved) throw new Error("missing schedule");
				const r = requestOf(
					reopened,
					publishWorkerParams(w.project, saved.params, reopened, true, true),
				);
				expect(r.file).toBe(file);
				expect(readFileSync(r.file, "utf8")).toBe(bytes);
				expect((await reopened.review(r.request, r.file)).review.hash).toBe(
					approval,
				);
				expect(w.requests).toEqual([]);
			} finally {
				if (previous === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
				else process.env.FISHCUT_OUTPUT_DIR = previous;
			}
		},
	);
	test("a default publish can use a recorded flat render and pins that file across restart", async () => {
		const previousOutput = process.env.FISHCUT_OUTPUT_DIR;
		try {
			const root = join(dirname(w.projectDir), "legacy-results");
			process.env.FISHCUT_OUTPUT_DIR = root;
			const folder = join(root, basename(w.projectDir));
			mkdirSync(folder, { recursive: true });
			const file = join(realpathSync(folder), "old.mp4");
			const contents = "old finished export";
			writeFileSync(file, contents);
			utimesSync(file, 2, 2);
			expect(() => publishFile(w.project, {})).toThrow(
				"the project has no export yet",
			);
			const log = join(w.projectDir, EXPORT_RECORDS);
			mkdirSync(dirname(log), { recursive: true });
			writeFileSync(log, exportRecord(file, 1));
			expect(() => publishFile(w.project, {})).toThrow(
				"the project has no export yet",
			);
			writeFileSync(log, exportRecord(file, Buffer.byteLength(contents)));
			expect(publishFile(w.project, {})).toBe(file);
			const approval = await approvalOf(w);
			const schedule = await w.scheduler.create(
				w.project,
				params({ approval }),
				WHEN,
			);
			expect(schedule.params.file).toBe(file);
			expect(schedule.params.result_file).toBeUndefined();

			const current = join(
				ensureOutputDirectory(projectOutputFolder(w.projectDir)),
				"new.mp4",
			);
			writeFileSync(current, "new result");
			utimesSync(current, 1, 1);
			expect(publishFile(w.project, {})).toBe(file);
			utimesSync(current, 3, 3);
			expect(publishFile(w.project, {})).toBe(current);
			const restarted = new Publisher({
				dir: w.data,
				vault: new MemoryVault(),
			});
			const saved = restarted.schedules.get(schedule.id);
			if (!saved) throw new Error("missing schedule");
			const resolved = requestOf(
				restarted,
				publishWorkerParams(w.project, saved.params, restarted, true, true),
			);
			expect(resolved.file).toBe(file);
			expect(
				(await restarted.review(resolved.request, resolved.file)).review.hash,
			).toBe(approval);
		} finally {
			if (previousOutput === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
			else process.env.FISHCUT_OUTPUT_DIR = previousOutput;
		}
	});

	test("an absolute pin saved before result subfolders fires only from the former project output folder", async () => {
		const previousOutput = process.env.FISHCUT_OUTPUT_DIR;
		try {
			const oldRoot = join(dirname(w.projectDir), "results");
			process.env.FISHCUT_OUTPUT_DIR = oldRoot;
			const folder = join(oldRoot, basename(w.projectDir));
			mkdirSync(folder, { recursive: true });
			const oldFile = join(folder, "short.mp4");
			writeFileSync(
				oldFile,
				readFileSync(join(w.projectDir, "exports", "short.mp4")),
			);
			const pinned = realpathSync(oldFile);
			const approved = { file: "exports/short.mp4" };
			const approval = await approvalOf(w, approved);
			const scheduled = await w.scheduler.create(
				w.project,
				params({ ...approved, approval }),
				WHEN,
			);
			// This is the record shape emitted by a daemon using a flat output folder. Read it through a fresh store.
			w.publisher.schedules.save({
				...scheduled,
				params: { ...scheduled.params, file: pinned },
			});
			const restarted = new Publisher({
				dir: w.data,
				vault: new MemoryVault(),
			});
			const saved = restarted.schedules.get(scheduled.id);
			const job = publishJobTypes(restarted).find(
				(j) => j.type === "publish.upload",
			);
			if (!saved || !job) throw new Error("missing pending publish");
			const worker = job.prepare(w.project, saved.params, {
				local: true,
				scheduled: true,
			}).worker;
			const resolved = requestOf(restarted, worker);
			expect(resolved.file).toBe(pinned);
			expect(
				(await restarted.review(resolved.request, resolved.file)).review.hash,
			).toBe(approval);
			for (const local of [true, false])
				expect(() => job.prepare(w.project, saved.params, { local })).toThrow(
					"portable path inside the project",
				);
			await expect(
				w.scheduler.create(w.project, saved.params, WHEN),
			).rejects.toMatchObject({ body: { code: "bad_params" } });
			const outside = join(oldRoot, "outside.mp4");
			writeFileSync(outside, "other file");
			const linked = join(folder, "link.mp4");
			symlinkSync(outside, linked);
			for (const file of [
				realpathSync(outside),
				join(dirname(pinned), "link.mp4"),
			])
				expect(() =>
					job.prepare(
						w.project,
						{ ...saved.params, file },
						{ local: true, scheduled: true },
					),
				).toThrow();
			writeFileSync(pinned, "changed since the review");
			expect(
				(await restarted.review(resolved.request, resolved.file)).review.hash,
			).not.toBe(approval);
		} finally {
			if (previousOutput === undefined) delete process.env.FISHCUT_OUTPUT_DIR;
			else process.env.FISHCUT_OUTPUT_DIR = previousOutput;
		}
	});

	test("another hash, a changed word, or a changed file is refused and nothing is kept", async () => {
		const approval = await approvalOf(w);
		const attempts: [string, () => Promise<unknown>][] = [
			[
				"wrong hash",
				() =>
					w.scheduler.create(
						w.project,
						params({ approval: "0".repeat(64) }),
						WHEN,
					),
			],
			[
				"changed word",
				() =>
					w.scheduler.create(
						w.project,
						params({ approval, title: "Other" }),
						WHEN,
					),
			],
		];
		for (const [name, run] of attempts)
			await expect(run(), name).rejects.toMatchObject({
				body: { code: "approval_mismatch" },
			});
		writeFileSync(join(w.projectDir, "exports", "short.mp4"), "second render");
		await expect(
			w.scheduler.create(w.project, params({ approval }), WHEN),
		).rejects.toMatchObject({ body: { code: "approval_mismatch" } });
		expect(w.publisher.schedules.list()).toEqual([]);
		expect(w.hold.held).toBe(false);
	});

	test("no approval, a time that is not ahead, an unconnected channel: refused", async () => {
		const approval = await approvalOf(w);
		await expect(
			w.scheduler.create(w.project, params(), WHEN),
		).rejects.toMatchObject({ body: { code: "approval_required" } });
		await expect(
			w.scheduler.create(
				w.project,
				params({ approval }),
				new Date(T0).toISOString(),
			),
		).rejects.toMatchObject({ body: { code: "bad_params" } });
		await expect(
			w.scheduler.create(w.project, params({ approval }), "soon"),
		).rejects.toMatchObject({ body: { code: "bad_params" } });
		new MemoryVault(); // the channel's token is gone
		const lone = new Publisher({ dir: w.data, vault: new MemoryVault() });
		const alone = new PublishScheduler({
			publisher: lone,
			run: w.realRun,
			now: () => w.clock.t,
		});
		await expect(
			alone.create(w.project, params({ approval }), WHEN),
		).rejects.toMatchObject({ body: { code: "not_connected" } });
	});

	test("the same exact upload twice is told so (cancel the first to change the time)", async () => {
		const approval = await approvalOf(w);
		const first = await w.scheduler.create(
			w.project,
			params({ approval }),
			WHEN,
		);
		await expect(
			w.scheduler.create(w.project, params({ approval }), WHEN),
		).rejects.toMatchObject({ body: { code: "already_scheduled" } });
		w.scheduler.cancel(first.id);
		await w.scheduler.create(w.project, params({ approval }), WHEN);
	});
});

describe("tick: the window and the sleep hold", () => {
	async function scheduled() {
		const approval = await approvalOf(w);
		return w.scheduler.create(w.project, params({ approval }), WHEN);
	}

	test("nothing is sent before the time, not even a millisecond early; the Mac is held awake", async () => {
		const s = await scheduled();
		w.clock.t = Date.parse(WHEN) - 1;
		w.scheduler.tick();
		expect(w.runs).toEqual([]);
		expect(w.publisher.schedules.get(s.id)?.status).toBe("scheduled");
		expect(w.hold.held).toBe(true);
	});

	test("at the time it sends once, records the publish record, and lets the Mac sleep again", async () => {
		const s = await scheduled();
		w.clock.t = Date.parse(WHEN);
		w.scheduler.tick();
		await ended(w, s.id);
		w.scheduler.tick();
		expect(w.runs.map((r) => r.id)).toEqual([s.id]);
		expect(w.publisher.schedules.get(s.id)).toMatchObject({
			status: "sent",
			recordId: "pub_1",
		});
		expect(w.hold.held).toBe(false);
		expect(w.hold.log).toEqual(["acquire", "release"]);
	});

	test("30 minutes late still sends; one millisecond more is missed and nothing is sent", async () => {
		const s = await scheduled();
		w.clock.t = Date.parse(WHEN) + SCHEDULE_LATE_MS + 1;
		w.scheduler.tick();
		await Bun.sleep(10);
		expect(w.runs).toEqual([]);
		expect(w.publisher.schedules.get(s.id)).toMatchObject({
			status: "missed",
			error: {
				code: "missed",
				failure: { step: "schedule", published: "no", retry: "now" },
			},
		});
		expect(w.hold.held).toBe(false);

		const w2 = world();
		const approval = await approvalOf(w2);
		const s2 = await w2.scheduler.create(
			w2.project,
			params({ approval }),
			WHEN,
		);
		w2.clock.t = Date.parse(WHEN) + SCHEDULE_LATE_MS;
		w2.scheduler.tick();
		await Bun.sleep(10);
		expect(w2.runs.map((r) => r.id)).toEqual([s2.id]);
	});

	test("a tick while it is sending does not send it again", async () => {
		const s = await scheduled();
		let release: () => void = () => {};
		w.outcome = () =>
			new Promise((r) => {
				release = () => r({ kind: "done", record: record("pub_1") });
			});
		w.clock.t = Date.parse(WHEN);
		w.scheduler.tick();
		w.scheduler.tick();
		w.scheduler.tick();
		expect(w.runs).toHaveLength(1);
		expect(w.publisher.schedules.list()[0]?.status).toBe("firing");
		expect(w.hold.held).toBe(true);
		release();
		expect((await ended(w, s.id)).status).toBe("sent");
	});

	test("how the job ended: uncertain keeps its record, failed names the reason, a throw is failed", async () => {
		const FAILURE = {
			step: "publish",
			why: "unmapped",
			published: "unknown",
			retry: "after_check",
			service: { name: "Instagram", httpStatus: 400, code: 99 },
		} as const;
		for (const [outcome, status, code, failure] of [
			[
				async (): Promise<RunOutcome> => ({
					kind: "done",
					record: record("pub_u", {
						status: "uncertain",
						error: {
							code: "upload_uncertain",
							message: "check",
							failure: FAILURE,
						},
					}),
				}),
				"uncertain",
				"upload_uncertain",
				// the record's facts are the schedule's (#2223)
				FAILURE,
			],
			[
				async (): Promise<RunOutcome> => ({
					kind: "failed",
					error: "upload_failed: the service said no",
				}),
				"failed",
				"upload_failed",
				{ step: "schedule", published: "no" },
			],
			[
				async (): Promise<RunOutcome> => {
					throw new Error("project folder is gone");
				},
				"failed",
				"unexpected",
				{ step: "schedule", published: "no" },
			],
		] as const) {
			const x = world();
			x.outcome = outcome;
			const approval = await approvalOf(x);
			const s = await x.scheduler.create(x.project, params({ approval }), WHEN);
			x.clock.t = Date.parse(WHEN);
			x.scheduler.tick();
			expect(await ended(x, s.id), status).toMatchObject({
				status,
				error: { code, failure },
			});
		}
	});
});

describe("a publish record the job left (stamped after the schedule started)", () => {
	// b6ddc6104: a completed, failed, or interrupted worker leaves a durable record.
	// Vary its outcome and timestamp; restarting twice is observationally idempotent.
	for (const [outcome, expected] of [
		["complete", "sent"],
		["failed", "failed"],
		["uploading", "uncertain"],
	] as const) {
		test(`a ${outcome} publish record recovers as ${expected} across generated restarts`, async () => {
			for (const lag of [1, 10_000]) {
				const x = world();
				const approval = await approvalOf(x);
				const schedule = await x.scheduler.create(
					x.project,
					params({ approval }),
					WHEN,
				);
				x.clock.t = Date.parse(WHEN);
				x.publisher.schedules.save({
					...schedule,
					status: "firing",
					startedAt: WHEN,
				});
				const id = `pub-${outcome}-${lag}`;
				x.publisher.store.saveRecord(
					record(id, {
						approval,
						status: outcome,
						createdAt: new Date(x.clock.t + lag).toISOString(),
					}),
				);
				x.clock.t += lag + 1;
				for (let restart = 0; restart < 2; restart++) {
					x.restart().start();
					expect(x.publisher.schedules.get(schedule.id)).toMatchObject({
						status: expected,
						recordId: id,
					});
					expect(x.runs).toEqual([]);
				}
				x.scheduler.stop();
			}
		});
	}

	test("a clean failure leaves a `failed` record: the schedule is failed, not uncertain; the record is linked", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		w.clock.t = Date.parse(WHEN);
		w.publisher.store.saveRecord(
			record("pub_failed", {
				approval: s.approval,
				status: "failed",
				createdAt: new Date(w.clock.t + 1).toISOString(),
				error: {
					code: "token_rejected",
					message: "the service refused the token",
				},
			}),
		);
		w.outcome = async () => ({
			kind: "failed",
			error: "token_rejected: the service refused the token",
		});
		w.scheduler.tick();
		expect(await ended(w, s.id)).toMatchObject({
			status: "failed",
			recordId: "pub_failed",
			error: { code: "token_rejected" },
		});
	});

	test("a worker that died mid-upload leaves `uploading`: uncertain; and a `failed` record found at restart is failed", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		w.clock.t = Date.parse(WHEN);
		w.publisher.schedules.save({
			...s,
			status: "firing",
			startedAt: new Date(w.clock.t).toISOString(),
		});
		w.publisher.store.saveRecord(
			record("pub_failed", {
				approval: s.approval,
				status: "failed",
				createdAt: new Date(w.clock.t + 1).toISOString(),
			}),
		);
		const again = w.restart();
		again.start();
		await Bun.sleep(10);
		expect(w.runs).toEqual([]);
		expect(w.publisher.schedules.get(s.id)).toMatchObject({
			status: "failed",
			recordId: "pub_failed",
		});
		again.stop();
	});
});

describe("approval at fire time: the real upload check against the file as it is then", () => {
	async function fireWith(change: (w: World) => void) {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		change(w);
		const real = new PublishScheduler({
			publisher: w.publisher,
			run: w.realRun,
			hold: w.hold,
			now: () => w.clock.t,
		});
		w.clock.t = Date.parse(WHEN);
		real.tick();
		return ended(w, s.id);
	}

	test("the file changed: refused, and no request reached the service", async () => {
		const s = await fireWith((x) =>
			writeFileSync(
				join(x.projectDir, "exports", "short.mp4"),
				"edited after approval",
			),
		);
		expect(s).toMatchObject({
			status: "refused",
			error: { code: "approval_mismatch" },
		});
		expect(w.requests).toEqual([]);
		expect(w.publisher.store.records()).toEqual([]);
	});

	test("the saved words changed: refused too", async () => {
		await w.publisher.saveCopy(
			w.projectDir,
			{ title: "T", description: "D", tags: [], pinnedComment: "" },
			"set",
		);
		const approval = await approvalOf(w, {});
		const s0 = await w.scheduler.create(
			w.project,
			{ channel: "Main", approval } as never,
			WHEN,
		);
		w.publisher.saveCopy(
			w.projectDir,
			{ title: "New title", description: "D", tags: [], pinnedComment: "" },
			"edit",
		);
		const real = new PublishScheduler({
			publisher: w.publisher,
			run: w.realRun,
			now: () => w.clock.t,
		});
		w.clock.t = Date.parse(WHEN);
		real.tick();
		expect(await ended(w, s0.id)).toMatchObject({
			status: "refused",
			error: { code: "approval_mismatch" },
		});
		expect(w.requests).toEqual([]);
	});

	test("a newer export later is another file: the approved one is still the one named", async () => {
		const s = await fireWith((x) =>
			writeFileSync(
				join(x.projectDir, "exports", "newer.mp4"),
				"a newer render",
			),
		);
		// the pinned file is unchanged, so the approval holds: whatever ends it here (this test has no app client for the
		// service), it is not a refusal of the approval
		expect(s.params.file).toBe("exports/short.mp4");
		expect(s.status).toBe("failed");
		expect(s.error?.code).not.toBe("approval_mismatch");
	});

	test("the same render already sent to the channel: refused as a duplicate, nothing sent", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		// something (an immediate upload) already claimed this render for this channel
		const hash = (
			await w.publisher.review(
				requestOf(
					w.publisher,
					publishWorkerParams(w.project, params(), w.publisher, false),
				).request,
				join(w.projectDir, "exports", "short.mp4"),
			)
		).file.sha256;
		expect(w.publisher.store.claim("yt", hash)).toBe(true);
		const real = new PublishScheduler({
			publisher: w.publisher,
			run: w.realRun,
			now: () => w.clock.t,
		});
		w.clock.t = Date.parse(WHEN);
		real.tick();
		expect(await ended(w, s.id)).toMatchObject({
			status: "refused",
			// not sent now, but what holds the claim may have been
			error: {
				code: "duplicate",
				failure: { published: "unknown", retry: "after_check" },
			},
		});
		expect(w.requests).toEqual([]);
	});
});

describe("restart: schedules live in files", () => {
	test("a schedule survives a restart and still fires at its time", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		const again = w.restart();
		again.start();
		expect(again.list().map((x) => [x.id, x.status])).toEqual([
			[s.id, "scheduled"],
		]);
		expect(w.hold.held).toBe(true);
		w.clock.t = Date.parse(WHEN);
		again.tick();
		expect((await ended(w, s.id)).status).toBe("sent");
		expect(w.runs.map((r) => r.id)).toEqual([s.id]);
		again.stop();
	});

	test("down past the window: after the restart it is missed, not sent", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		w.clock.t = Date.parse(WHEN) + 2 * 3_600_000;
		const again = w.restart();
		again.start();
		await Bun.sleep(10);
		expect(w.runs).toEqual([]);
		expect(w.publisher.schedules.get(s.id)?.status).toBe("missed");
		again.stop();
	});

	test("one that was firing when the daemon stopped is never started again", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		w.clock.t = Date.parse(WHEN);
		w.publisher.schedules.save({
			...s,
			status: "firing",
			startedAt: new Date(w.clock.t).toISOString(),
		});
		const again = w.restart();
		again.start();
		await Bun.sleep(10);
		expect(w.runs).toEqual([]);
		expect(w.publisher.schedules.get(s.id)).toMatchObject({
			status: "failed",
			error: { code: "interrupted" },
		});
		again.stop();
	});

	test("a firing one whose worker left a record is linked to it, as sent or uncertain, never retried", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		const startedAt = new Date(T0).toISOString();
		w.publisher.schedules.save({ ...s, status: "firing", startedAt });
		w.publisher.store.saveRecord({
			...record("pub_left", {
				approval: s.approval,
				status: "uploading",
				createdAt: new Date(T0 + 1).toISOString(),
			}),
			// a worker that is gone: reads as uncertain
			pid: 2 ** 22 + 1,
		});
		const again = w.restart();
		again.start();
		await Bun.sleep(10);
		expect(w.runs).toEqual([]);
		expect(w.publisher.schedules.get(s.id)).toMatchObject({
			status: "uncertain",
			recordId: "pub_left",
		});
		again.stop();
	});
});

describe("cancel", () => {
	test("a waiting schedule is canceled, never sent, and the Mac is let go", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		expect(w.scheduler.cancel(s.id).status).toBe("canceled");
		expect(w.scheduler.cancel(s.id).status).toBe("canceled");
		w.clock.t = Date.parse(WHEN);
		w.scheduler.tick();
		await Bun.sleep(10);
		expect(w.runs).toEqual([]);
		expect(w.hold.held).toBe(false);
	});

	test("an unknown id is 404; one that is sending or ended says so", async () => {
		expect(() => w.scheduler.cancel("sch_nope")).toThrow(/no schedule/);
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		w.publisher.schedules.save({ ...s, status: "firing" });
		expect(() => w.scheduler.cancel(s.id)).toThrow(/already sending/);
		w.publisher.schedules.save({ ...s, status: "sent" });
		expect(() => w.scheduler.cancel(s.id)).toThrow(/already ended/);
	});

	test("disconnecting the channel cancels what waited for it, with the reason", async () => {
		const approval = await approvalOf(w);
		const s = await w.scheduler.create(w.project, params({ approval }), WHEN);
		await w.publisher.disconnect("yt");
		expect(w.publisher.schedules.get(s.id)).toMatchObject({
			status: "canceled",
			error: { code: "channel_removed" },
		});
	});
});

describe("caffeinateHold", () => {
	test("a damaged schedule file does not escape from the scheduler tick", () => {
		const schedules = join(w.data, "schedules");
		mkdirSync(schedules, { recursive: true });
		writeFileSync(join(schedules, "damaged.json"), "not json");
		expect(() => w.scheduler.tick()).not.toThrow();
		expect(w.hold.held).toBe(false);
	});

	test("runs `caffeinate -i -w <daemon pid>` while held and stops it on release; `off` holds nothing", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-hold-"));
		dirs.push(dir);
		const out = join(dir, "args.txt");
		const stub = join(dir, "caffeinate-stub");
		writeFileSync(stub, `#!/bin/sh\necho "$@" > ${out}\nexec sleep 30\n`);
		chmodSync(stub, 0o755);
		const hold = caffeinateHold({ FISHCUT_SLEEP_HOLD: stub }, 4242);
		hold.acquire();
		hold.acquire();
		expect(hold.held).toBe(true);
		for (let i = 0; i < 100 && !Bun.file(out).size; i++) await Bun.sleep(20);
		expect(readFileSync(out, "utf8").trim()).toBe("-i -w 4242");
		hold.release();
		expect(hold.held).toBe(false);
		const off = caffeinateHold({ FISHCUT_SLEEP_HOLD: "off" });
		off.acquire();
		expect(off.held).toBe(false);
	});
});
