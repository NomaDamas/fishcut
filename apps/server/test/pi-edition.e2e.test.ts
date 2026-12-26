// 새 판 asked for in a conversation (#2725), through a real daemon and the real CLI against a scripted model: the request
// goes on in the new project, from the start window and from a video's own conversation, which also stays and goes on.
// The page is the window on this computer (its session cookie). Every video and post is invented.
import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type PiAgentAction,
	type PiAgentState,
	piAgentActionLabel,
} from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { PublishingStore } from "@fishcut/core/publishing";

const root = join(import.meta.dir, "../../..");
const POST = "instagram:edition-a";
const FIX = "이 영상 첫 마디를 고쳐서 다시 올리자";

type Message = { role: string; content: unknown };
type Turn = { messages: Message[]; tools: string[] };
/** What the model does with one request: a tool call, words, or nothing until the turn is stopped. */
type Step =
	| { argv: string[] }
	| { tool: string; args?: object }
	| { say: string }
	| "hang";

const chunk = (delta: object, finish_reason: string | null) =>
	`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
let calls = 0;
function reply(step: Step) {
	const headers = { "content-type": "text/event-stream" };
	if (step === "hang")
		return new Response(
			new ReadableStream({
				start: (stream) =>
					stream.enqueue(
						new TextEncoder().encode(chunk({ role: "assistant" }, null)),
					),
			}),
			{ headers },
		);
	const called =
		"argv" in step
			? { name: "fishcut_cli", arguments: { argv: step.argv } }
			: "tool" in step
				? { name: step.tool, arguments: step.args ?? {} }
				: undefined;
	const delta = called
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${++calls}`,
						type: "function",
						function: {
							name: called.name,
							arguments: JSON.stringify(called.arguments),
						},
					},
				],
			}
		: { content: (step as { say: string }).say };
	return new Response(
		chunk({ role: "assistant", ...delta }, null) +
			chunk({}, called ? "tool_calls" : "stop") +
			"data: [DONE]\n\n",
		{ headers },
	);
}

const text = (content: unknown) => JSON.stringify(content);
/** The last message a person or the daemon wrote to the model. */
const lastSaid = (turn: Turn) =>
	text(turn.messages.findLast((m) => m.role === "user")?.content);
/** The tool answers since that message. */
const answers = (turn: Turn) =>
	turn.messages
		.slice(turn.messages.findLastIndex((m) => m.role === "user") + 1)
		.filter((m) => m.role === "tool")
		.map((m) => JSON.parse(String(m.content)));

test("a 새 판 asked for in a conversation takes the request with it, and a video's conversation stays too", async () => {
	const dir = realpathSync(mkdtempSync("/tmp/fc-edition-chat-"));
	const data = join(dir, "data"),
		pi = join(dir, "pi"),
		socket = join(dir, "daemon.sock"),
		source = join(data, "projects", "devdemo");
	mkdirSync(pi);
	mkdirSync(data);

	// what the model was asked, and the script it answers from
	const asked: Turn[] = [];
	let script: (turn: Turn) => Step = () => ({ say: "Done." });
	let failure: unknown;
	const model = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 0,
		async fetch(req) {
			const body = (await req.json()) as {
				messages: Message[];
				tools: { function: { name: string } }[];
			};
			const turn = {
				messages: body.messages,
				tools: body.tools.map((t) => t.function.name),
			};
			asked.push(turn);
			try {
				return reply(script(turn));
			} catch (error) {
				failure = error;
				return new Response("Fixture stopped", { status: 400 });
			}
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
	const info = join(data, "daemon.json");
	const launch = async () => {
		rmSync(info, { force: true });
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
		for (
			let i = 0;
			i < 250 && !(await Bun.file(info).exists()) && daemon.exitCode === null;
			i++
		)
			await Bun.sleep(40);
		return daemon;
	};
	let daemon = await launch();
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
	/** The window on this computer: what a person's page sends. */
	const page = async () => {
		const { url } = JSON.parse(readFileSync(info, "utf8")) as { url: string };
		const launched = (await (
			await fetch("http://localhost/api/launch-url", { unix: socket })
		).json()) as { url: string };
		const opened = await fetch(launched.url, { redirect: "manual" });
		const headers = {
			cookie: opened.headers.get("set-cookie")?.split(";")[0] ?? "",
			origin: url,
			"content-type": "application/json",
		};
		return async (
			path: string,
			body?: object,
			method = body ? "POST" : "GET",
		) => {
			const res = await fetch(`${url}${path}`, {
				method,
				headers,
				body: body && JSON.stringify(body),
			});
			return { status: res.status, body: await res.json() };
		};
	};

	try {
		await cli("create", source, "--name", "Dev demo");
		for (const command of [
			{ type: "frame.apply", params: { frame: "letterbox" } },
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "첫 마디" },
						{ id: "l2", text: "둘째 마디" },
					],
				},
			},
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["첫 마디", "둘째 마디"],
				},
			},
		])
			await cli("--project", source, "apply", JSON.stringify(command));
		const store = new PublishingStore(join(data, "publishing"));
		const at = new Date(Date.now() - 86_400_000).toISOString();
		store.saveChannel({
			id: "ch_sample",
			platform: "instagram",
			name: "sample channel",
			createdAt: at,
		});
		store.saveRecord({
			id: "record-a",
			project: source,
			channelId: "ch_sample",
			platform: "instagram",
			filename: "x.mp4",
			sha256: "a",
			bytes: 1,
			title: "first words",
			privacy: "public",
			postId: "edition-a",
			url: "https://www.instagram.com/reel/AAAAAAAAAAA/",
			status: "complete",
			approval: "a",
			createdAt: at,
		});
		const document = join(source, "document.json");
		const before = [readFileSync(document, "utf8"), statSync(document).mtimeMs];

		let api = await page();
		const get = async (path: string) => (await api(path)).body;
		const projects = async () =>
			(await get("/api/projects")).projects as {
				id: string;
				name: string;
				path: string;
				app_opened_at?: string;
			}[];
		const sourceId = (await projects())[0]?.id as string;
		const conversation = async (of: string, id?: string) =>
			(await get(`${of}${id ? `?conversation=${id}` : ""}`))
				.agent as PiAgentState;
		const workspace = "/api/agent/workspace";
		const projectAgent = (id: string) => `/api/projects/${id}/agent`;
		const until = async (done: () => Promise<boolean> | boolean) => {
			const deadline = Date.now() + 40_000;
			while (!(await done())) {
				if (failure) throw failure;
				if (Date.now() > deadline)
					throw new Error("the turn did not get there");
				await Bun.sleep(60);
			}
		};
		const newConversation = async () =>
			(await api(`${workspace}/conversations`, {})).body.agent
				.conversation_id as string;
		const ask = (of: string, words: string, id?: string) =>
			api(`${of}/prompt${id ? `?conversation=${id}` : ""}`, {
				text: words,
				model: "local/fixture",
			});

		// ---- the start window: find the post, make its 새 판, and go on there
		let continued: Turn | undefined;
		script = (turn) => {
			if (turn.tools.includes("project_create")) {
				const done = answers(turn);
				const next: Step[] = [
					{ argv: ["publish", "report"] },
					{ argv: ["create", "--edition", "--post", POST] },
					{ argv: ["create", "--edition", "--post", POST] },
					{ say: "새 판을 만들었고 거기서 이어 갑니다." },
				];
				if (done.length === 3)
					expect(done[2]).toMatchObject({ code: "already_attempted" });
				return next[done.length] as Step;
			}
			continued = turn;
			return { say: "새 판에서 첫 마디를 고치겠습니다." };
		};
		const first = await newConversation();
		expect((await ask(workspace, FIX, first)).status).toBe(200);
		let state: PiAgentState;
		await until(async () => {
			state = await conversation(workspace, first);
			return !state.running && !!continued;
		});
		state = await conversation(workspace, first);
		expect(state.error).toBeNull();
		const made = state.created_project_id as string;
		expect(made).toBeString();
		const after = await projects();
		expect(after).toHaveLength(2);
		const edition = after.find((p) => p.id === made);
		expect(edition?.name).toBe("Dev demo 새 판");
		// a person asked in the app, so it stands first on the home screen (#2656)
		expect(edition?.app_opened_at).toBeString();
		const named = (state.actions ?? []).filter(
			(a) => a.operation === "edition",
		);
		expect(named).toHaveLength(2);
		expect(piAgentActionLabel(named[0] as PiAgentAction)).toBe("새 판 만들기");
		for (const action of state.actions ?? [])
			expect(JSON.stringify(action)).not.toContain(dir);

		// the project turn has the words said before it and the notice that this is already the new edition
		await until(
			async () => !(await conversation(projectAgent(made))).project_running,
		);
		const notice = continued?.messages.findLast((m) => m.role === "user");
		expect(text(notice?.content)).toContain("new edition");
		expect(text(notice?.content)).toContain("do not create another");
		expect(continued?.messages.some((m) => text(m.content).includes(FIX))).toBe(
			true,
		);
		const carried = await conversation(projectAgent(made));
		expect(carried.messages.map((m) => m.text)).toEqual([
			FIX,
			"새 판을 만들었고 거기서 이어 갑니다.",
			"새 판에서 첫 마디를 고치겠습니다.",
		]);
		expect(carried.created_project_id).toBeUndefined();
		// the start window's conversation is over
		expect((await ask(workspace, "하나 더", first)).body.error.code).toBe(
			"pi_project_created",
		);

		// ---- a video's own conversation: the request goes on in the 새 판, and this conversation stays and goes on
		/** What the turn that carried a request on was asked, last first. */
		let carriedOn: Turn | undefined;
		let carriedStep: Step = { say: "새 판에서 첫 마디를 고치겠습니다." };
		script = (turn) => {
			expect(turn.tools).not.toContain("project_create");
			const done = answers(turn);
			if (lastSaid(turn).includes("Fishcut notice")) {
				carriedOn = turn;
				// the turn that carries the request on makes no 새 판 of the one it works in
				if (done.length === 0 && typeof carriedStep !== "string")
					return { argv: ["create", "--edition"] };
				if (done.length)
					expect(done[0]).toMatchObject({ code: "already_attempted" });
				return carriedStep;
			}
			if (!lastSaid(turn).includes("새 판")) return { say: "네." };
			const next: Step[] = [
				{ argv: ["create", "--edition"] },
				// one a request: the second is refused
				{ argv: ["create", "--edition"] },
				{ say: "새 판을 만들었습니다. 홈에서 열 수 있습니다." },
			];
			if (done.length === 2)
				expect(done[1]).toMatchObject({ code: "already_attempted" });
			return next[done.length] as Step;
		};
		const idle = (of: string) =>
			until(async () => !(await conversation(of)).project_running);
		const added = async (known: { id: string }[]) =>
			(await projects()).filter((p) => !known.some((q) => q.id === p.id));
		const own = projectAgent(sourceId);
		let known = await projects();
		await ask(own, "이 영상 새 판 만들어서 고쳐 줘");
		await idle(own);
		const stayed = await conversation(own);
		expect(stayed.error).toBeNull();
		const [second] = await added(known);
		expect(second?.name).toBe("Dev demo 새 판 2");
		expect(second?.app_opened_at).toBeString();
		expect(stayed.created_project_id).toBe(second?.id);
		const secondAgent = projectAgent(second?.id as string);
		await idle(secondAgent);
		const taken = await conversation(secondAgent);
		expect(taken.error).toBeNull();
		expect(taken.messages.map((m) => m.text)).toEqual([
			"이 영상 새 판 만들어서 고쳐 줘",
			"새 판을 만들었습니다. 홈에서 열 수 있습니다.",
			"새 판에서 첫 마디를 고치겠습니다.",
		]);
		expect(lastSaid(carriedOn as Turn)).toContain(
			"the earlier messages it answers or agrees to",
		);
		expect(await added(known)).toHaveLength(1);
		// the source conversation answers what is said in it next, and names no project for that request
		expect((await ask(own, "고마워")).status).toBe(200);
		await idle(own);
		const thanked = await conversation(own);
		expect(thanked.messages.at(-1)?.text).toBe("네.");
		expect(thanked.created_project_id).toBeUndefined();
		// what an earlier turn made is not handed over again
		expect(await conversation(secondAgent)).toEqual(taken);

		// a later request makes another one, and the conversation as it stands goes there
		known = await projects();
		carriedStep = "hang";
		await ask(own, "새 판 하나 더 만들어 줘");
		await idle(own);
		const [third] = await added(known);
		const thirdAgent = projectAgent(third?.id as string);
		expect((await conversation(own)).created_project_id).toBe(third?.id);
		expect(
			(await conversation(thirdAgent)).messages.map((m) => m.text),
		).toEqual([
			"이 영상 새 판 만들어서 고쳐 줘",
			"새 판을 만들었습니다. 홈에서 열 수 있습니다.",
			"고마워",
			"네.",
			"새 판 하나 더 만들어 줘",
			"새 판을 만들었습니다. 홈에서 열 수 있습니다.",
		]);
		expect((await conversation(secondAgent)).error).toBeNull();
		// what is said to the source while the carried turn runs is not steered into it
		expect((await conversation(thirdAgent)).running).toBe(true);
		const steered = await api(`${own}/steer`, { text: "하나 더" });
		expect(steered.body.error.code).toBe("pi_agent_idle");
		// a stop on the source conversation reaches the turn that carries its request on
		await api(`${own}/cancel`, {});
		await idle(thirdAgent);

		// after the source's next request, a stop there leaves the carried turn alone
		known = await projects();
		await ask(own, "새 판 하나만 더 만들어 줘");
		await idle(own);
		const [fourthMade] = await added(known);
		const fourthAgent = projectAgent(fourthMade?.id as string);
		script = () => "hang";
		await ask(own, "음");
		await until(async () => (await conversation(own)).running);
		await api(`${own}/cancel`, {});
		await idle(own);
		expect((await conversation(fourthAgent)).running).toBe(true);
		await api(`${fourthAgent}/cancel`, {});
		await idle(fourthAgent);

		// ---- a stop on the start window's conversation reaches the turn that carried it on
		script = (turn) => {
			if (!turn.tools.includes("project_create")) return "hang";
			return answers(turn).length === 0
				? { argv: ["create", "--edition", "--post", POST] }
				: { say: "이어 갑니다." };
		};
		const stopped = await newConversation();
		await ask(workspace, FIX, stopped);
		let hung = "";
		await until(async () => {
			const started = await conversation(workspace, stopped);
			hung = started.created_project_id ?? "";
			return (
				!started.running &&
				!!hung &&
				(await conversation(projectAgent(hung))).running
			);
		});
		await api(`${workspace}/cancel?conversation=${stopped}`, {});
		await idle(projectAgent(hung));

		// ---- the 새 판's own conversation is told it is not posted yet, until it is (#2778)
		const folder = (await projects()).find((p) => p.id === made)?.path;
		const inspected = async () => {
			let answer: Record<string, unknown> | undefined;
			script = (turn) => {
				const [done] = answers(turn);
				if (!done) return { tool: "project_inspect" };
				answer = done;
				return { say: "봤습니다." };
			};
			await ask(projectAgent(made), "이 영상 뭐야");
			await idle(projectAgent(made));
			return answer;
		};
		expect(await inspected()).toMatchObject({ new_edition: true });
		store.saveRecord({
			id: "record-b",
			project: folder as string,
			channelId: "ch_sample",
			platform: "instagram",
			filename: "x.mp4",
			sha256: "b",
			bytes: 1,
			title: "second words",
			privacy: "public",
			postId: "edition-b",
			url: "https://www.instagram.com/reel/BBBBBBBBBBB/",
			status: "complete",
			approval: "a",
			createdAt: at,
		});
		const after_publish = await inspected();
		expect(after_publish?.id).toBe(made);
		expect(after_publish).not.toHaveProperty("new_edition");

		// ---- after a restart: the same conversations say the same
		daemon.kill("SIGTERM");
		await daemon.exited;
		daemon = await launch();
		api = await page();
		expect((await conversation(workspace, first)).created_project_id).toBe(
			made,
		);
		// the source's last request made none
		expect(
			(await conversation(projectAgent(sourceId))).created_project_id,
		).toBeUndefined();
		expect((await ask(workspace, "하나 더", first)).body.error.code).toBe(
			"pi_project_created",
		);
		// the terminal chat makes one the same way, and nobody opened it in the app (#2656)
		script = (turn) => {
			if (!turn.tools.includes("project_create"))
				return { say: "이어 갑니다." };
			return answers(turn).length === 0
				? { argv: ["create", "--edition", "--post", POST] }
				: { say: "만들었습니다." };
		};
		const fourth = await newConversation();
		const listed = (await projects()).map((p) => p.id);
		await cli(
			"agent",
			"prompt",
			FIX,
			"--workspace",
			"--conversation",
			fourth,
			"--model",
			"local/fixture",
		);
		// past the handoff, so that whatever marks a project has run
		await until(async () => {
			const talk = await conversation(workspace, fourth);
			return !talk.running && !!talk.created_project_id;
		});
		const talk = await conversation(workspace, fourth);
		const terminal = (await projects()).find(
			(p) => p.id === talk.created_project_id,
		);
		expect(listed).not.toContain(terminal?.id);
		expect(terminal?.app_opened_at).toBeUndefined();
		// ---- the 새 판's conversation asks for permission as the one the request was made in does (#2572, #2778)
		const outside = join(dir, "outside.txt");
		let refusal = "";
		const editionFrom = async (words: string, unattended: boolean) => {
			known = await projects();
			script = (turn) => {
				if (!lastSaid(turn).includes("do not create another"))
					return answers(turn).length === 0
						? { argv: ["create", "--edition"] }
						: { say: "새 판을 만들었습니다." };
				if (!unattended) return { say: "이어 갑니다." };
				const last = turn.messages.at(-1);
				if (last?.role !== "tool")
					return { tool: "write", args: { path: outside, content: "x" } };
				refusal = text(last.content);
				return { say: "쓰지 못했습니다." };
			};
			await api(`${own}/prompt`, {
				text: words,
				model: "local/fixture",
				...(unattended ? { unattended } : {}),
			});
			await idle(own);
			const [edition] = await added(known);
			const agent = projectAgent(edition?.id as string);
			await idle(agent);
			return (await conversation(agent)).permission_mode;
		};
		const setMode = (path: string, mode: string) =>
			api(`${path}/permission-mode`, { mode }, "PUT");
		expect((await setMode(own, "yolo")).status).toBe(200);
		expect(await editionFrom("새 판을 만들어 줘", false)).toBe("yolo");
		// the conversation's own mode goes over, not the one saved for new conversations since
		await setMode(own, "default");
		await setMode("/api/agent", "yolo");
		// and where nobody can answer the first turn, nobody can answer the one that carries it on
		expect(await editionFrom("새 판을 하나 더 만들어 줘", true)).toBe(
			"default",
		);
		expect(refusal).toContain("nobody can answer");
		expect(existsSync(outside)).toBe(false);
		await setMode("/api/agent", "default");

		// no request of the model's failed an expectation on the way
		expect(failure).toBeUndefined();
		// the source was only read all along
		expect([
			readFileSync(document, "utf8"),
			statSync(document).mtimeMs,
		]).toEqual(before);
	} finally {
		daemon.kill("SIGTERM");
		await daemon.exited;
		model.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}, 120_000);
