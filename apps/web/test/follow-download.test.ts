// 가져가 분석 on a phone (#2717): how a download is followed through the project's event stream, and what a retry of a take
// does again. No daemon: the stream, the document and the job are the test's own.
import { describe, expect, test } from "bun:test";
import { type Asset, REFERENCE_KIND } from "@fishcut/core/document";
import {
	type DownloadPort,
	type DownloadState,
	followDownload,
} from "../src/pages/projects/lib/follow-download.ts";
import {
	runTake,
	type Take,
	type TakePort,
} from "../src/pages/projects/lib/run-take.ts";
import type { JobRecord } from "../src/shared/api/daemon.ts";
import { DaemonError } from "../src/shared/api/daemon-transport.ts";

const VIDEO = "https://www.youtube.com/shorts/abcdefghijk";
const OTHER = "https://www.youtube.com/shorts/bcdefghijkl";
const candidate = { id: "youtube:abcdefghijk", url: VIDEO };

const job = (id: string, over: Partial<JobRecord> = {}): JobRecord => ({
	id,
	type: "reference.download",
	project_id: "p",
	status: "queued",
	progress: 0,
	message: null,
	result: null,
	error: null,
	...over,
});
const done = (id: string, reference: string) =>
	job(id, { status: "done", result: { reference_id: reference } });
const reference = (id: string, url: string): Asset => ({
	id,
	kind: REFERENCE_KIND,
	props: { source_url: url },
});
const lost = () =>
	new DaemonError(0, {
		code: "daemon_unavailable",
		message: "no answer",
		retryable: true,
		next_command: null,
		next_argv: null,
	});
const refused = () =>
	new DaemonError(403, {
		code: "remote_route_forbidden",
		message: "이 기기에서는 할 수 없습니다.",
		retryable: false,
		next_command: null,
		next_argv: null,
	});

/** Lets every promise that can go on do so. */
const settle = () => new Promise((r) => setTimeout(r, 0));
async function until(check: () => boolean) {
	for (let i = 0; i < 200 && !check(); i++)
		await new Promise((r) => setTimeout(r, 1));
	expect(check()).toBe(true);
}

/** One project: every `events` call is one more stream, and `start` answers when the test says so. */
function fakeProject() {
	const streams: {
		listeners: Map<string, ((e: Event) => void)[]>;
		closed: boolean;
		onerror: ((e: Event) => void) | null;
	}[] = [];
	const assets: Asset[] = [];
	const asked: {
		url: string;
		answer(job: JobRecord): void;
		refuse(error: Error): void;
	}[] = [];
	let reads = 0;
	const port: DownloadPort = {
		events() {
			const listeners = new Map<string, ((e: Event) => void)[]>();
			const stream = {
				listeners,
				closed: false,
				onerror: null as ((e: Event) => void) | null,
				addEventListener(type: string, listener: (e: Event) => void) {
					listeners.set(type, [...(listeners.get(type) ?? []), listener]);
				},
				close() {
					stream.closed = true;
				},
			};
			streams.push(stream);
			return stream;
		},
		read: async () => {
			reads++;
			return { assets: [...assets] };
		},
		start: (_project, url) =>
			new Promise((answer, refuse) => {
				asked.push({ url, answer, refuse });
			}),
	};
	return {
		port,
		assets,
		asked,
		streams,
		reads: () => reads,
		send(type: string, data: unknown = {}) {
			for (const stream of streams)
				if (!stream.closed)
					for (const listener of stream.listeners.get(type) ?? [])
						listener({ data: JSON.stringify(data) } as unknown as Event);
		},
		drop() {
			for (const stream of streams)
				if (!stream.closed) stream.onerror?.(new Event("error"));
		},
	};
}

function follow(
	project: ReturnType<typeof fakeProject>,
	of: { id: string; url: string } = candidate,
) {
	const states: DownloadState[] = [];
	const ends: { id?: string | undefined; error?: string }[] = [];
	const download = followDownload(project.port, {
		projectId: "p",
		candidate: of,
		onChange: (state) => states.push(state),
		retryMs: 1,
	});
	void download.done.then(
		(id) => ends.push({ id }),
		(e: Error) => ends.push({ error: e.message }),
	);
	return { states, ends, stop: download.stop };
}

describe("following a download", () => {
	test("the stream is opened first; at its hello the job is asked for and its events say how it goes", async () => {
		const project = fakeProject();
		const run = follow(project);
		expect(project.streams).toHaveLength(1);
		await settle();
		expect(project.asked).toHaveLength(0);
		project.send("hello");
		await until(() => project.asked.length === 1);
		expect(project.asked[0]?.url).toBe(VIDEO);
		project.asked[0]?.answer(job("a"));
		await settle();
		// no number is made up while the job has said none
		expect(run.states.at(-1)).toEqual({ progress: null, lost: false });
		project.send("job", job("a", { status: "running", progress: 0.4 }));
		expect(run.states.at(-1)).toEqual({ progress: 0.4, lost: false });
		// another job of the same project is not this one
		project.send("job", done("z", "not_ours"));
		await settle();
		expect(run.ends).toEqual([]);
		project.send("job", done("a", "ref_1"));
		await settle();
		expect(run.ends).toEqual([{ id: "ref_1" }]);
		expect(project.streams[0]?.closed).toBe(true);
	});

	test("a video the project already holds is not asked for", async () => {
		const project = fakeProject();
		project.assets.push(reference("ref_had", VIDEO));
		const run = follow(project);
		project.send("hello");
		await until(() => run.ends.length === 1);
		expect(run.ends).toEqual([{ id: "ref_had" }]);
		expect(project.asked).toHaveLength(0);
		expect(project.streams[0]?.closed).toBe(true);
	});

	test("an end that the stream tells before the answer to the request is kept", async () => {
		const project = fakeProject();
		const run = follow(project);
		project.send("hello");
		await until(() => project.asked.length === 1);
		project.send("job", done("a", "ref_1"));
		await settle();
		expect(run.ends).toEqual([]);
		project.asked[0]?.answer(job("a"));
		await until(() => run.ends.length === 1);
		expect(run.ends).toEqual([{ id: "ref_1" }]);
	});

	test("after a break the next hello reads the document and asks again; the same job goes on", async () => {
		const project = fakeProject();
		const run = follow(project);
		project.send("hello");
		await until(() => project.asked.length === 1);
		project.asked[0]?.answer(job("a"));
		await settle();
		project.drop();
		expect(run.states.at(-1)?.lost).toBe(true);
		project.send("hello");
		await until(() => project.asked.length === 2);
		project.asked[1]?.answer(job("a", { status: "running", progress: 0.7 }));
		await settle();
		expect(run.states.at(-1)).toEqual({ progress: 0.7, lost: false });
		project.send("job", done("a", "ref_1"));
		await settle();
		expect(run.ends).toEqual([{ id: "ref_1" }]);
	});

	test("a download that ended during a break is found in the document, and not started again", async () => {
		const project = fakeProject();
		const run = follow(project);
		project.send("hello");
		await until(() => project.asked.length === 1);
		project.asked[0]?.answer(job("a"));
		await settle();
		project.drop();
		project.assets.push(reference("ref_late", `${VIDEO}?si=x`));
		project.send("hello");
		await until(() => run.ends.length === 1);
		expect(run.ends).toEqual([{ id: "ref_late" }]);
		expect(project.asked).toHaveLength(1);
	});

	test("a request with no answer is sent again by itself", async () => {
		const project = fakeProject();
		const run = follow(project);
		project.send("hello");
		await until(() => project.asked.length === 1);
		project.asked[0]?.refuse(lost());
		await until(() => project.asked.length === 2);
		expect(run.states.some((state) => state.lost)).toBe(true);
		project.asked[1]?.answer(job("a"));
		await settle();
		expect(run.states.at(-1)?.lost).toBe(false);
		expect(run.ends).toEqual([]);
	});

	test("a hello during a pass runs one more after it, never two at once", async () => {
		const project = fakeProject();
		follow(project);
		project.send("hello");
		await until(() => project.asked.length === 1);
		project.send("hello");
		project.send("hello");
		await settle();
		expect(project.asked).toHaveLength(1);
		project.asked[0]?.answer(job("a"));
		await until(() => project.asked.length === 2);
		project.asked[1]?.answer(job("a"));
		await settle();
		expect(project.asked).toHaveLength(2);
	});

	test("a failed or stopped job, a refusal and a closed project end it with why", async () => {
		for (const [end, why] of [
			[
				job("a", { status: "failed", error: "Video unavailable" }),
				"Video unavailable",
			],
			[job("a", { status: "failed" }), "내려받기 실패"],
			[job("a", { status: "canceled", error: "cancelled" }), "내려받기 취소됨"],
		] as const) {
			const project = fakeProject();
			const run = follow(project);
			project.send("hello");
			await until(() => project.asked.length === 1);
			project.asked[0]?.answer(job("a"));
			await settle();
			project.send("job", end);
			await settle();
			expect(run.ends).toEqual([{ error: why }]);
			expect(project.streams[0]?.closed).toBe(true);
		}
		const project = fakeProject();
		const run = follow(project);
		project.send("hello");
		await until(() => project.asked.length === 1);
		project.asked[0]?.refuse(refused());
		await until(() => run.ends.length === 1);
		expect(run.ends).toEqual([{ error: "이 기기에서는 할 수 없습니다." }]);
		await new Promise((r) => setTimeout(r, 10));
		expect(project.asked).toHaveLength(1);

		const closed = fakeProject();
		const gone = follow(closed);
		closed.send("closed");
		await settle();
		expect(gone.ends).toEqual([{ error: "Mac에서 영상이 닫혔습니다." }]);
	});

	test("two at once end each by its own job", async () => {
		const project = fakeProject();
		const first = follow(project);
		const second = follow(project, {
			id: "youtube:bcdefghijkl",
			url: OTHER,
		});
		project.send("hello");
		await until(() => project.asked.length === 2);
		for (const ask of project.asked)
			ask.answer(job(ask.url === VIDEO ? "a" : "b"));
		await settle();
		project.send("job", done("b", "ref_b"));
		await settle();
		expect(second.ends).toEqual([{ id: "ref_b" }]);
		expect(first.ends).toEqual([]);
		project.send("job", done("a", "ref_a"));
		await settle();
		expect(first.ends).toEqual([{ id: "ref_a" }]);
	});

	test("stopped, it closes the stream and says nothing more", async () => {
		const project = fakeProject();
		const run = follow(project);
		project.send("hello");
		await until(() => project.asked.length === 1);
		run.stop();
		project.asked[0]?.answer(done("a", "ref_1"));
		await settle();
		expect(project.streams[0]?.closed).toBe(true);
		expect(run.ends).toEqual([]);
	});
});

/**
 * The take's four steps, each counted; `fail` names the one that does not work yet. The videos are the Mac's: a request for
 * a new one is answered with the same one for as long as that is in the lists.
 */
function fakeSteps() {
	const calls: string[] = [];
	const videos = new Map<string, string>();
	const state = { fail: "", lost: false };
	const step = (name: string, said: string) => {
		calls.push(said);
		if (state.fail === name) throw new Error(`${name} failed`);
	};
	const gone = new Error("not in the lists");
	const listed = (project: string) => {
		if (project !== "mine" && ![...videos.values()].includes(project))
			throw gone;
	};
	let made = 0;
	const port: TakePort = {
		save: async (_, notes) => step("save", `save ${notes}`),
		make: async (name, request) => {
			step("make", `make ${name}`);
			const id = videos.get(request) ?? `made${++made}`;
			videos.set(request, id);
			if (state.lost) throw lost();
			return { id, name: name ?? "프로젝트" };
		},
		attach: async (_, project) => {
			step("attach", `attach ${project}`);
			listed(project);
		},
		gone: (error) => error === gone,
		download: async (project) => {
			step("download", `download ${project}`);
			return "ref_1";
		},
	};
	return { port, calls, state, videos };
}
const take = (over: Partial<Take> = {}): Take => ({
	candidate: { id: candidate.id, url: VIDEO, title: "아침/루틴  정리" },
	notes: "첫 컷",
	saved: false,
	projectId: undefined,
	name: "새 영상",
	request: "example-take",
	...over,
});

describe("a take", () => {
	test("saves with the memo, makes the video, attaches and downloads", async () => {
		const { port, calls } = fakeSteps();
		expect(await runTake(port, take())).toEqual({
			projectId: "made1",
			referenceId: "ref_1",
		});
		expect(calls).toEqual([
			"save 첫 컷",
			"make 아침 루틴 정리",
			"attach made1",
			"download made1",
		]);
	});

	test("tried again it goes on from the video it has: never a second new one", async () => {
		for (const fail of ["attach", "download"]) {
			const { port, calls, state } = fakeSteps();
			const work = take();
			state.fail = fail;
			await expect(runTake(port, work)).rejects.toThrow(`${fail} failed`);
			expect(work.projectId).toBe("made1");
			state.fail = "";
			await runTake(port, work);
			expect(calls.filter((c) => c.startsWith("make"))).toHaveLength(1);
			expect(calls.filter((c) => c.startsWith("save"))).toHaveLength(1);
			expect(calls.at(-1)).toBe("download made1");
		}
	});

	test("when the answer to a new video was lost, the next try gets that video", async () => {
		const { port, calls, state, videos } = fakeSteps();
		const work = take();
		state.lost = true;
		await expect(runTake(port, work)).rejects.toThrow("no answer");
		expect(work.projectId).toBeUndefined();
		state.lost = false;
		expect((await runTake(port, work)).projectId).toBe("made1");
		expect(videos.size).toBe(1);
		expect(calls.filter((c) => c.startsWith("save"))).toHaveLength(1);
		// another take is another request
		await runTake(port, take({ request: "example-other" }));
		expect(videos.size).toBe(2);
	});

	test("a video of an earlier try that left the lists since is made anew; one the person chose is not", async () => {
		const { port, calls, state, videos } = fakeSteps();
		const work = take();
		state.fail = "download";
		await expect(runTake(port, work)).rejects.toThrow("download failed");
		videos.clear();
		state.fail = "";
		expect(await runTake(port, work)).toEqual({
			projectId: "made2",
			referenceId: "ref_1",
		});
		expect(calls.slice(-4)).toEqual([
			"attach made1",
			"make 아침 루틴 정리",
			"attach made2",
			"download made2",
		]);
		const chosen = take({ projectId: "closed" });
		await expect(runTake(port, chosen)).rejects.toThrow("not in the lists");
		expect(chosen.projectId).toBe("closed");
		expect(calls.at(-1)).toBe("attach closed");
	});

	test("into a video that is there nothing is made; a candidate without a link is not downloaded", async () => {
		const { port, calls } = fakeSteps();
		expect(
			await runTake(
				port,
				take({
					projectId: "mine",
					candidate: { id: candidate.id, url: "", title: "사라진 영상" },
				}),
			),
		).toEqual({ projectId: "mine", referenceId: undefined });
		expect(calls).toEqual(["save 첫 컷", "attach mine"]);
	});
});
