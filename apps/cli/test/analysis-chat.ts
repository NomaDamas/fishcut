// What the tests of the 구성 제안 (#2542) share: a real daemon whose Pi talks to a fake model, and an 분석 프로젝트 with a
// downloaded-looking reference and a made-up 분석 묶음. No network and no real model.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { FFMPEG, ffmpegCache } from "@fishcut/core/ffmpeg";
import { $ } from "bun";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	BREAKDOWN,
	JUDGEMENT,
} from "../../../packages/core/test/synthetic-analysis-record.ts";
import {
	type ModelAnswer,
	startFakeModel,
} from "../../../scripts/proof/e2e/fake-model.ts";
import { cleanup, cli, startDaemon, tempDir } from "./helpers.ts";

export const LINK = "https://www.youtube.com/shorts/AAAAAAAAAAA";
export const NAME = "question-twist";

export async function analysisChat(prefix: string, daemonArgs?: string[]) {
	const root = tempDir(prefix);
	/** What the model answers next, in order; "Done." when nothing is left. */
	const answers: ModelAnswer[] = [];
	const model = startFakeModel(
		join(root, "pi"),
		() => answers.shift() ?? "Done.",
	);
	const env = {
		// Pi and the skills of the person running the tests stay out; the pinned FFmpeg does not
		HOME: root,
		FISHCUT_FFMPEG_CACHE: ffmpegCache(),
		PI_OFFLINE: "1",
		PI_CODING_AGENT_DIR: join(root, "pi"),
	};
	const start = () => startDaemon(root, env, undefined, daemonArgs);
	let daemon = await start();
	const run = async (...args: string[]) => {
		const got = await cli(daemon.dataDir, [...args, "--json"], { env });
		if (got.code !== 0)
			throw new Error(`${args.join(" ")}: ${got.stdout}${got.stderr}`);
		return got.json;
	};
	const http = async (path: string, body?: object, headers: object = {}) => {
		const res = await fetch(daemon.url + path, {
			method: body ? "POST" : "GET",
			headers: {
				authorization: `Bearer ${daemon.token}`,
				"content-type": "application/json",
				...headers,
			},
			body: body && JSON.stringify(body),
		});
		// biome-ignore lint/suspicious/noExplicitAny: test reads the daemon's JSON
		return { status: res.status, json: (await res.json()) as any };
	};
	const state = async (id: string): Promise<PiAgentState> =>
		(await http(`/api/projects/${id}/agent`)).json.agent;
	/** One message to the project's conversation, from the window; the state once the turn is over. */
	const say = async (id: string, text: string, ...then: ModelAnswer[]) => {
		answers.push(...then);
		const sent = await http(`/api/projects/${id}/agent/prompt`, { text });
		if (sent.status !== 200) throw new Error(JSON.stringify(sent.json));
		const until = Date.now() + 15_000;
		for (;;) {
			const agent = await state(id);
			if (!agent.running) {
				if (agent.error) throw new Error(agent.error);
				return agent;
			}
			if (Date.now() > until) throw new Error("the turn did not finish");
			await Bun.sleep(30);
		}
	};
	/** What the last tool call of the last turn got back. */
	const toolAnswer = () => {
		const last = model.requests.at(-1)?.last;
		if (last?.role !== "tool") throw new Error("no tool answered last");
		return JSON.parse(last.text);
	};
	const video = join(root, "ref.mp4");
	await makeReferenceFixture(video);
	writeFileSync(
		join(root, "ref.info.json"),
		JSON.stringify({
			webpage_url: LINK,
			title: "합성 시험용 제목",
			channel: "합성 채널",
		}),
	);
	/** The 분석 프로젝트 of `LINK`, its reference and the analysis of it. */
	const project: { id: string; path: string } = (
		await run("create", "--analysis", LINK)
	).project;
	const reference: string = (
		await run("--project", project.path, "reference", "add", video)
	).reference_id;
	const bundle = join(
		project.path,
		"analysis/references",
		reference,
		"rea-video",
	);
	mkdirSync(bundle, { recursive: true });
	const analyse = (breakdown: object) =>
		writeFileSync(join(bundle, "breakdown.json"), JSON.stringify(breakdown));
	analyse(BREAKDOWN);
	writeFileSync(
		join(bundle, "fishcut-run.json"),
		JSON.stringify({
			source_sha256: new Bun.CryptoHasher("sha256")
				.update(readFileSync(video))
				.digest("hex"),
		}),
	);
	// the pictures rea-video leaves of a cut: the sheet the agent looks at, and the first frame; cut 5 has lost the latter
	mkdirSync(join(bundle, "shots"));
	const frame = join(root, "frame.jpg");
	await $`${FFMPEG} -y -loglevel error -i ${video} -frames:v 1 ${frame}`;
	for (const name of ["shot_002", "shot_002_first", "shot_005"])
		copyFileSync(frame, join(bundle, "shots", `${name}.jpg`));
	/** The model's look at the pictures of these cuts. */
	const look = (...cuts: number[]): ModelAnswer => ({
		name: "reference_look",
		args: {
			reference_id: reference,
			images: cuts.map((cut) => `shots/shot_00${cut}.jpg`),
		},
	});
	/** The model's call of `template_propose`. */
	const proposal = (over: object = {}): ModelAnswer => ({
		name: "template_propose",
		args: {
			reference_id: reference,
			frame: "fullscreen",
			name: NAME,
			judgement: JUDGEMENT,
			cuts: [
				[1, 1],
				[2, 4],
				[5, 6],
			],
			...over,
		},
	});
	return {
		root,
		env,
		get daemon() {
			return daemon;
		},
		async restart() {
			await daemon.stop();
			daemon = await start();
			await run("open", project.path);
		},
		model,
		answers,
		run,
		http,
		state,
		say,
		toolAnswer,
		project,
		reference,
		analyse,
		look,
		proposal,
		async close() {
			await daemon.stop();
			model.stop();
			cleanup(root);
		},
	};
}
