// The start window's conversation puts two posts into one video and reads the result (#2686), through a real daemon and
// the real CLI against a scripted model. No video is open, no approval stands before it, and no service is called: the
// posts and their channels are invented records in the data folder.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { PublishingStore } from "@fishcut/core/publishing";

const root = join(import.meta.dir, "../../..");
// an id of TikTok's length: it has to reach the model whole
const CLIP = "tiktok:9999999999999999999";
const REEL = "instagram:1000000000000000001";

type Message = { role: string; content: unknown };

function reply(step: number, argv?: string[]) {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const output = argv
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${step}`,
						type: "function",
						function: {
							name: "fishcut_cli",
							arguments: JSON.stringify({ argv }),
						},
					},
				],
			}
		: { content: "Done." };
	return new Response(
		chunk({ role: "assistant", ...output }, null) +
			chunk({}, argv ? "tool_calls" : "stop") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

function seed(data: string) {
	const store = new PublishingStore(join(data, "publishing"));
	const at = new Date(Date.now() - 86_400_000).toISOString();
	for (const [platform, postId, title, url] of [
		[
			"tiktok",
			"9999999999999999999",
			"first words",
			"https://www.tiktok.com/@sample/video/9999999999999999999",
		],
		[
			"instagram",
			"1000000000000000001",
			"other words",
			"https://www.instagram.com/reel/BBBBBBBBBBB/",
		],
	] as const) {
		store.saveChannel({
			id: `ch_${platform}`,
			platform,
			name: `${platform} sample`,
			createdAt: at,
		});
		store.saveRecord({
			id: `record-${platform}`,
			project: "",
			channelId: `ch_${platform}`,
			platform,
			filename: "x.mp4",
			sha256: postId,
			bytes: 1,
			title,
			privacy: "public",
			postId,
			url,
			status: "complete",
			approval: "a",
			createdAt: at,
		});
	}
}

test("the start window's conversation joins two posts, and publish report then counts one video", async () => {
	const dir = mkdtempSync("/tmp/fc-videos-chat-");
	const data = join(dir, "data");
	const pi = join(dir, "pi");
	const socket = join(dir, "daemon.sock");
	mkdirSync(pi);
	mkdirSync(data);
	seed(data);

	// what `fishcut_cli` answered, in order
	const results = Promise.withResolvers<unknown[]>();
	const calls = [
		["publish", "report"],
		["publish", "join", CLIP, "https://www.instagram.com/p/BBBBBBBBBBB/"],
		["publish", "report"],
	];
	const model = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const { messages } = (await req.json()) as { messages: Message[] };
			const answered = messages.filter((m) => m.role === "tool");
			const next = calls[answered.length];
			if (next) return reply(answered.length, next);
			results.resolve(answered.map((m) => JSON.parse(String(m.content))));
			return reply(answered.length);
		},
	});
	writeFileSync(
		join(pi, "models.json"),
		JSON.stringify({
			providers: {
				local: {
					baseUrl: `${model.url.origin}/v1`,
					api: "openai-completions",
					apiKey: "fixture",
					models: [{ id: "fixture" }],
				},
			},
		}),
	);
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		TMPDIR: dir,
		FISHCUT_DATA_DIR: data,
		FISHCUT_SOCKET: socket,
		PI_OFFLINE: "1",
		PI_CODING_AGENT_DIR: pi,
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_CHANNEL_SYNC: "off",
		FISHCUT_WEB_SYNC: "off",
		FISHCUT_EXIT_WITH_PID: String(process.pid),
		FISHCUT_FFMPEG_CACHE: ffmpegCache(),
		FISHCUT_BUILD_STAMP: process.env.FISHCUT_BUILD_STAMP,
	};
	const daemon = Bun.spawn(
		[
			process.execPath,
			"apps/server/main.ts",
			"--socket",
			socket,
			"--port",
			"0",
		],
		{ cwd: root, env, stdout: "ignore", stderr: "inherit" },
	);
	const cli = async (...args: string[]) => {
		const p = Bun.spawn(
			[process.execPath, "apps/cli/main.ts", ...args, "--json"],
			{ cwd: root, env, stdout: "pipe", stderr: "pipe" },
		);
		const [out, err, code] = await Promise.all([
			new Response(p.stdout).text(),
			new Response(p.stderr).text(),
			p.exited,
		]);
		if (code) throw Error(out + err);
		return JSON.parse(out);
	};
	try {
		const file = join(data, "daemon.json");
		for (
			let i = 0;
			i < 250 && !(await Bun.file(file).exists()) && daemon.exitCode === null;
			i++
		)
			await Bun.sleep(40);
		const conversation = (await cli("agent", "new", "--workspace")).agent
			.conversation_id as string;
		await cli(
			"agent",
			"prompt",
			"Count my two uploads as one video",
			"--workspace",
			"--conversation",
			conversation,
			"--model",
			"local/fixture",
		);
		const [before, joined, after] = await Promise.race([
			results.promise,
			Bun.sleep(40_000).then(() => {
				throw new Error("the model was not answered three times");
			}),
		]);

		expect(before).toMatchObject({ ok: true, videos: { total: 2 } });
		expect(joined).toEqual({
			ok: true,
			already: false,
			posts: [
				{
					id: REEL,
					channel_id: "ch_instagram",
					channel: "instagram sample",
					title: "other words",
				},
				{
					id: CLIP,
					channel_id: "ch_tiktok",
					channel: "tiktok sample",
					title: "first words",
				},
			],
		});
		const one = after as {
			videos: { total: number; list: { posts: { id: string }[] }[] };
		};
		expect(one.videos.total).toBe(1);
		expect(one.videos.list[0]?.posts.map((p) => p.id).sort()).toEqual([
			REEL,
			CLIP,
		]);
	} finally {
		daemon.kill("SIGTERM");
		await daemon.exited;
		model.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}, 60_000);
