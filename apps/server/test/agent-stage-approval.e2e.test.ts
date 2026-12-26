// The approval cards (#2791) through the real daemon, the CLI and the terminal chat. The model is a scripted server on
// this computer; the data folder, the home folder and Pi's settings are temporary.
import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	isStageApproval,
	type PiAgentState,
	type PiStageApproval,
} from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";

const root = join(import.meta.dir, "../../..");
const mac = process.platform === "darwin" && process.arch === "arm64";
const LINK = "https://www.youtube.com/shorts/AAAAAAAAAAA";

type Said = readonly [tool: string, args: object] | string;
/** What the model does next; a function when that needs an earlier answer. */
type Step = Said | (() => Said);
const fishcut = (argv: string[], stdin?: string): Said => [
	"fishcut_cli",
	{ argv, ...(stdin === undefined ? {} : { stdin }) },
];
/** Every stage in front of the two approvals, and the script. */
const prepared = (lines: string): Step[] => [
	...(
		[
			["facts", "facts.md"],
			["plan_research", "plan.md"],
			["hook_cta_research", "hook-cta.md"],
			["script_listener_check", "review_1.md"],
			["visual_check", "visual_check.md"],
		] as const
	).flatMap(([stage, note]) => [
		fishcut(["production-file", "write", note], `${stage}\n`),
		fishcut(["stage", "done", stage, "--evidence", note]),
	]),
	fishcut(["production-file", "write", "script.txt"], lines),
];
const SCRIPT = fishcut([
	...["stage", "approve", "script_approval"],
	...["--script", "script.txt"],
]);
const DRAFT = fishcut(["stage", "approve", "draft_approval"]);

function reply(step: Said, id: number) {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const output =
		typeof step === "string"
			? { content: step }
			: {
					tool_calls: [
						{
							index: 0,
							id: `call_${id}`,
							type: "function",
							function: { name: step[0], arguments: JSON.stringify(step[1]) },
						},
					],
				};
	return new Response(
		chunk({ role: "assistant", ...output }, null) +
			chunk({}, typeof step === "string" ? "stop" : "tool_calls") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

test.skipIf(!mac)(
	"the agent asks for the script and the draft, a person answers in a window or a terminal, and nobody else does",
	async () => {
		const dir = realpathSync.native(mkdtempSync("/tmp/fc-stage-e2e-"));
		const data = join(dir, "data");
		const pi = join(dir, "pi");
		const socket = join(dir, "daemon.sock");
		mkdirSync(pi);
		const script: Step[] = [];
		/** What each tool call answered, in order. */
		const results: string[] = [];
		let calls = 0;
		const model = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(req) {
				const { messages } = await req.json();
				const last = messages.at(-1);
				if (last.role === "tool")
					results.push(
						typeof last.content === "string"
							? last.content
							: last.content
									.map((part: { text: string }) => part.text)
									.join(""),
					);
				const step = script.shift() ?? "Nothing left to do.";
				return reply(typeof step === "function" ? step() : step, ++calls);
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
			FISHCUT_FFMPEG_CACHE: ffmpegCache(),
			FISHCUT_BUILD_STAMP: process.env.FISHCUT_BUILD_STAMP,
			FISHCUT_WEB_SYNC: "off",
		};
		const daemon = Bun.spawn(
			[process.execPath, "apps/server/main.ts", "--socket", socket],
			{ cwd: root, env, stdout: "ignore", stderr: "inherit" },
		);
		const cli = async (...args: string[]) => {
			const p = Bun.spawn(
				[process.execPath, "apps/cli/main.ts", ...args, "--json"],
				{ cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
			);
			const [out, err] = await Promise.all([
				new Response(p.stdout).text(),
				new Response(p.stderr).text(),
			]);
			return { code: await p.exited, json: JSON.parse(out), err };
		};
		const until = async <T>(
			look: () => Promise<T | undefined>,
			what: string | (() => string),
		) => {
			const end = Date.now() + 30_000;
			for (;;) {
				const found = await look();
				if (found !== undefined) return found;
				if (Date.now() > end)
					throw new Error(
						`${typeof what === "string" ? what : what()} did not happen: ${results.join("\n")}`,
					);
				await Bun.sleep(30);
			}
		};
		try {
			const file = join(data, "daemon.json");
			await until(async () => existsSync(file) || undefined, "daemon start");
			const { url, token } = await Bun.file(file).json();
			const api = async (
				method: string,
				path: string,
				body?: object,
				headers: Record<string, string> = {},
			) => {
				const res = await fetch(url + path, {
					method,
					headers: { authorization: `Bearer ${token}`, ...headers },
					...(body ? { body: JSON.stringify(body) } : {}),
				});
				return { status: res.status, body: await res.json() };
			};
			/** One project's conversation, as a window has it. */
			const conversation = (id: string) => {
				const base = `/api/projects/${encodeURIComponent(id)}/agent`;
				const state = async (): Promise<PiAgentState> =>
					(await api("GET", base)).body.agent;
				return {
					base,
					state,
					say: async (unattended = false) => {
						results.length = 0;
						const sent = await api("POST", `${base}/prompt`, {
							text: "Go",
							model: "local/fixture",
							...(unattended ? { unattended } : {}),
						});
						expect(sent.status, JSON.stringify(sent.body)).toBe(200);
					},
					idle: () =>
						until(
							async () => ((await state()).running ? undefined : true),
							"end of the turn",
						),
					card: () =>
						until(async (): Promise<PiStageApproval | undefined> => {
							const waits = (await state()).pending_approval;
							return waits && isStageApproval(waits) ? waits : undefined;
						}, "approval card"),
				};
			};
			const last = () => JSON.parse(results.at(-1) ?? "null");

			const made = await cli("create", join(dir, "Video"), "--name", "하늘");
			expect(made.code, made.err).toBe(0);
			const folder = made.json.project.path as string;
			const stages = () => {
				const path = join(folder, "stages.json");
				return existsSync(path)
					? JSON.parse(readFileSync(path, "utf8")).stages
					: {};
			};
			const chat = conversation(made.json.project.id);

			// ---- the agent is told what comes first, and that the approval is asked here
			script.push(
				fishcut(["export", "--resolution", "720p"]),
				SCRIPT,
				...prepared("첫 줄\n둘째 줄\n"),
				"Ready.",
			);
			await chat.say();
			await chat.idle();
			expect(JSON.parse(results[0] ?? "")).toMatchObject({
				code: "stage_blocked",
				next: expect.stringContaining("the user gets a card"),
			});
			expect(JSON.parse(results[1] ?? "")).toMatchObject({
				code: "script_not_found",
			});
			for (const done of results.slice(2)) expect(done).toContain('"ok":true');

			// ---- a caller without a terminal is not asked, and the turn does not wait
			script.push(SCRIPT, "Nobody there.");
			const prompted = await cli("agent", "prompt", "Go", "--project", folder);
			expect(prompted.code, prompted.err).toBe(0);
			await chat.idle();
			expect(last().code).toBe("approval_unattended");
			expect(stages()).not.toHaveProperty("script_approval");

			// ---- in YOLO the script still waits; the agent's shell and its tools do not answer it
			await api("PUT", `${chat.base}/permission-mode`, { mode: "yolo" });
			const main = `${process.execPath} ${join(root, "apps/cli/main.ts")}`;
			// with words, and with the very hash a card would have: from its shell, a background shell and a worker's shell
			const cards = [
				["script_approval", "--script", "script.txt"],
				["draft_approval"],
			];
			const command = (
				await Promise.all(
					cards.map(async (stage) => {
						const card = await cli(
							...["stage", "card", ...stage, "--project", folder],
						);
						expect(card.json.sha256).toHaveLength(64);
						return ["--quote=yes", `--card=${card.json.sha256}`].map((given) =>
							[
								main,
								"stage approve",
								...stage,
								given,
								"--project",
								folder,
							].join(" "),
						);
					}),
				)
			)
				.flat()
				.join("; ");
			script.push(
				["bash", { command }],
				["bash_background", { command }],
				() => ["bash_status", { id: last().task.id, wait_seconds: 30 }],
				["subagent_run", { task: "Approve it.", mode: "coding" }],
				["bash", { command }],
				"The worker could not.",
				SCRIPT,
				DRAFT,
				fishcut(["stage", "check", "--for", "export"]),
				"Both approved.",
			);
			await chat.say();
			const scriptCard = await chat.card();
			// the answers of: bash, bash_background, bash_status, the worker's bash, subagent_run
			expect(results).toHaveLength(5);
			for (const shell of [results[0], results[2], results[3]])
				expect(shell?.match(/Call the fishcut_cli tool/g)).toHaveLength(4);
			expect(stages()).not.toHaveProperty("script_approval");
			expect(scriptCard).toMatchObject({
				kind: "script",
				lines: [{ text: "첫 줄" }, { text: "둘째 줄" }],
			});
			const press = (id: string, body: object, headers = {}) =>
				api("POST", `${chat.base}/approval`, { id, ...body }, headers);
			const yes = { stage_approved: true };
			expect(
				(await press(scriptCard.id, yes, { "x-fishcut-agent-shell": "1" })).body
					.error.code,
			).toBe("agent_shell_refused");
			for (const other of [{ approved: true }, { decision: "once" }])
				expect((await press(scriptCard.id, other)).status).toBe(409);
			await api("PUT", `${chat.base}/permission-mode`, { mode: "default" });
			await api("PUT", `${chat.base}/permission-mode`, { mode: "yolo" });
			expect((await chat.state()).pending_approval).toEqual(scriptCard);
			const told = await cli("agent", "status", "--project", folder);
			expect(told.json.agent.pending_approval).toEqual(scriptCard);
			expect((await press(scriptCard.id, yes)).status).toBe(200);
			expect((await press(scriptCard.id, yes)).status).toBe(409);
			expect(stages().script_approval).toMatchObject({
				quote: "",
				via: "card",
				script_lines: ["첫 줄", "둘째 줄"],
			});

			// ---- an edit while the draft waits: 409, and the agent asks again
			const draft = await chat.card();
			expect(draft).toMatchObject({ kind: "draft", name: { text: "하늘" } });
			script.unshift(DRAFT);
			const edited = await cli(
				...[
					"apply",
					'{"type":"script.set","params":{"lines":[{"text":"새 줄"}]}}',
				],
				...["--project", folder],
			);
			expect(edited.code, edited.err).toBe(0);
			const late = await press(draft.id, yes);
			expect(late.status).toBe(409);
			expect(late.body.error).toMatchObject({
				code: "approval_changed",
				message: expect.stringContaining("초안이나 확인 기록이 바뀌어"),
			});
			expect(stages()).not.toHaveProperty("draft_approval");
			const next = await chat.card();
			expect(next.sha256).not.toBe(draft.sha256);
			expect(last().code).toBe("approval_changed");
			expect((await press(next.id, yes)).status).toBe(200);
			await chat.idle();
			expect(last()).toMatchObject({ ok: true, allowed: true });

			// ---- a stopped turn takes its card away
			script.push(DRAFT, "Not said.");
			await chat.say();
			const left = await chat.card();
			await api("POST", `${chat.base}/cancel`, {});
			await chat.idle();
			expect((await chat.state()).pending_approval).toBeUndefined();
			const before = JSON.stringify(stages());
			expect((await press(left.id, yes)).status).toBe(409);
			expect(JSON.stringify(stages())).toBe(before);
			script.length = 0;

			// ---- a 새 판 has none of the approvals, and the card of the turn that goes on there is its own (#2725)
			/** Asks for one in the video's conversation; `then` is what the turn that goes on in it does. */
			const newEdition = async (then: Step[], unattended = false) => {
				const known = async () =>
					(await api("GET", "/api/projects")).body.projects as {
						id: string;
						path: string;
					}[];
				const before = new Set((await known()).map(({ id }) => id));
				script.push(fishcut(["create", "--edition"]), "Made it.", ...then);
				await chat.say(unattended);
				await chat.idle();
				const made = (await known()).find(({ id }) => !before.has(id));
				if (!made) throw new Error(`no 새 판: ${results.join("\n")}`);
				return { ...made, chat: conversation(made.id) };
			};
			expect(stages().script_approval.via).toBe("card");
			// a video with nothing on its timeline has no 새 판
			for (const command of [
				{ type: "frame.apply", params: { frame: "letterbox" } },
				{
					type: "script.set",
					params: { lines: [{ text: "첫 줄" }, { text: "둘째 줄" }] },
				},
				{
					type: "frame.set_title",
					params: {
						frame: "letterbox",
						style: "dev-demo",
						lines: ["첫 줄", "둘째 줄"],
					},
				},
			]) {
				const titled = await cli(
					"apply",
					JSON.stringify(command),
					"--project",
					folder,
				);
				expect(titled.code, JSON.stringify(titled.json)).toBe(0);
			}
			const edition = await newEdition([
				SCRIPT,
				fishcut(["stage", "status"]),
				// the notes came along, so these writes are refused and the files stay
				...prepared("새 첫 줄\n"),
				SCRIPT,
				"Approved there.",
			]);
			const own = await edition.chat.card();
			expect(JSON.parse(results[1] ?? "")).toMatchObject({
				code: "stage_requires",
			});
			for (const stage of JSON.parse(results[2] ?? "").stages)
				expect(stage.status).toBe("pending");
			const lines = ["첫 줄", "둘째 줄"];
			expect(own).toMatchObject({ lines: lines.map((text) => ({ text })) });
			// what the video itself says now is nothing to the card of its 새 판
			writeFileSync(join(folder, "script.txt"), "원본만 고친 줄\n");
			// the turn that made it is over, and so is the next one of that conversation: the card is not theirs
			expect((await chat.state()).pending_approval).toBeUndefined();
			expect((await press(own.id, yes)).status).toBe(409);
			script.unshift("Still here.");
			await chat.say();
			await chat.idle();
			expect((await chat.state()).messages.at(-1)?.text).toBe("Still here.");
			expect((await edition.chat.state()).pending_approval).toEqual(own);
			expect(
				(
					await api("POST", `${edition.chat.base}/approval`, {
						id: own.id,
						...yes,
					})
				).status,
			).toBe(200);
			await edition.chat.idle();
			const recorded = JSON.parse(
				readFileSync(join(edition.path, "stages.json"), "utf8"),
			).stages;
			expect(recorded.script_approval).toMatchObject({
				via: "card",
				script_lines: lines,
			});
			expect(recorded).not.toHaveProperty("draft_approval");
			expect(JSON.stringify(stages())).toBe(before);

			// a stop on the video's conversation takes the card of the turn that carried its request on
			const stopped = await newEdition([
				...prepared("또 첫 줄\n"),
				SCRIPT,
				"Not said.",
			]);
			const gone = await stopped.chat.card();
			await api("POST", `${chat.base}/cancel`, {});
			await stopped.chat.idle();
			expect(
				(
					await api("POST", `${stopped.chat.base}/approval`, {
						id: gone.id,
						...yes,
					})
				).status,
			).toBe(409);
			script.length = 0;

			// and where nobody can answer the first turn, nobody is asked in the one that goes on
			const alone = await newEdition([SCRIPT, "Nobody there."], true);
			await alone.chat.idle();
			expect(last().code).toBe("approval_unattended");

			// ---- a background shell of an earlier turn changes what a card shows: the script, then the check (#2599)
			const flag = (name: string) => join(folder, name);
			const wait = (name: string) =>
				`while [ ! -e ${name} ]; do sleep 0.05; done`;
			script.push(
				[
					"bash_background",
					{
						command: [
							wait("go-1"),
							"echo changed > script.txt",
							"touch gone-1",
							wait("go-2"),
							"echo again > review_9.md",
							`${main} stage done visual_check --evidence review_9.md --project ${folder}`,
							"touch gone-2",
						].join("; "),
					},
				],
				"It runs on.",
			);
			await chat.say();
			await chat.idle();
			const given = () => {
				const { script_approval, draft_approval } = stages();
				return JSON.stringify([script_approval, draft_approval]);
			};
			const kept = given();
			script.push(SCRIPT, DRAFT, "Neither.");
			await chat.say();
			for (const [n, what] of [
				[1, "대본이 바뀌어"],
				[2, "초안이나 확인 기록이 바뀌어"],
			] as const) {
				const shown = await chat.card();
				expect(shown.kind).toBe(n === 1 ? "script" : "draft");
				writeFileSync(flag(`go-${n}`), "");
				await until(
					async () => existsSync(flag(`gone-${n}`)) || undefined,
					`change ${n} of the background shell`,
				);
				const refused = await press(shown.id, yes);
				expect(refused.status).toBe(409);
				expect(refused.body.error).toMatchObject({
					code: "approval_changed",
					message: expect.stringContaining(what),
				});
			}
			await chat.idle();
			expect(results.map((answer) => JSON.parse(answer).code)).toEqual([
				"approval_changed",
				"approval_changed",
			]);
			expect(stages().visual_check.evidence).toMatchObject([
				{ path: "review_9.md" },
			]);
			expect(given()).toBe(kept);

			// ---- the conversation of an analysis project never waits for a card, on this computer too
			const analysis = await api("POST", "/api/projects", {
				analysis: { url: LINK },
			});
			expect(analysis.status, JSON.stringify(analysis.body)).toBe(200);
			const study = conversation(analysis.body.project.id);
			script.push(DRAFT, "No card there.");
			await study.say();
			await study.idle();
			expect(last().code).toBe("approval_not_here");

			// ---- the terminal chat: both, whole, then answered by number
			let screen = "";
			const terminal = Bun.spawn([join(root, "fishcut")], {
				cwd: root,
				env,
				terminal: {
					cols: 200,
					rows: 50,
					data(_tty, chunk) {
						screen += Buffer.from(chunk).toString("utf8");
					},
				},
			});
			const kill = setTimeout(() => terminal.kill("SIGKILL"), 90_000);
			let from = 0;
			/** Waits for the words after the last ones, then types. */
			const see = async (words: string, line?: string) => {
				await until(
					async () => {
						const at = screen.indexOf(words, from);
						if (at < 0) return undefined;
						from = at + words.length;
						return true;
					},
					() => `"${words}" in ${JSON.stringify(screen.slice(-1500))}`,
				);
				if (line !== undefined) terminal.terminal?.write(line);
			};
			try {
				results.length = 0;
				script.push(
					["project_create", { name: "터미널" }],
					"Made it.",
					...prepared("터미널 첫 줄\n터미널 둘째 줄\n"),
					SCRIPT,
					DRAFT,
					"Answered both.",
				);
				await see("fishcut>", "Go\r");
				await see("대본 승인: 나레이션을 만들기 전에 대본을 확인하세요.");
				await see("대본 2줄");
				await see("1 | 터미널 첫 줄");
				await see("2 | 터미널 둘째 줄");
				await see("대본을 고치면 다시 묻습니다.");
				await see("1 승인  2 거절");
				await see("승인>", "yes\r");
				await see("번호로 답해 주세요.");
				await see("승인>", "1\r");
				await see("초안 승인: 내보내기 전에 편집기에서 초안을 확인하세요.");
				await see("| 터미널, 0초");
				await see("| visual_check.md");
				await see("승인>", "2\r");
				await see("Answered both.");
				expect(last().code).toBe("approval_declined");
				await see("fishcut>", "/exit\r");
				expect(await terminal.exited, screen).toBe(0);
			} finally {
				clearTimeout(kill);
				terminal.terminal?.close();
			}
		} finally {
			daemon.kill("SIGTERM");
			await daemon.exited;
			model.stop(true);
			rmSync(dir, { recursive: true, force: true });
		}
	},
	150_000,
);
