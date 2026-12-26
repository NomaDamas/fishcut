import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";

const root = join(import.meta.dir, "../../..");
// Set this to fishcut.app/Contents/Resources/fishcut to run the same scenario on the shipped runtime.
const packaged = process.env.FISHCUT_TEST_PROGRAM_ROOT;
const program = packaged || root;
const bun = packaged ? join(packaged, "bin", "bun") : process.execPath;
const prompt =
	"GIPHY에서 손을 흔드는 애니메이션 3개를 찾아서 각각 3초씩 이어 붙여 주세요.";
const query = "waving animation";
const guidesPath = ".agents/skills/fishcut/references/asset-discovery.md";
const clips = ["a", "b", "c"];
type Call = { name: string; args: Record<string, unknown> };
const guide = (args: Call["args"]): Call => ({ name: "fishcut_guide", args });
const cli = (...argv: string[]): Call => ({
	name: "fishcut_cli",
	args: { argv },
});

type Result = Record<string, unknown>;
async function* storyboard(): AsyncGenerator<Call, void, Result> {
	const skill = yield guide({ topic: "skill" });
	expect(JSON.stringify(skill)).toContain("WORKFLOW.md");
	let discovery = yield guide({ path: guidesPath, page: 1 });
	expect(discovery.path).toBe(guidesPath);
	while (!String(discovery.content).toLowerCase().includes("giphy")) {
		const page = Number(discovery.page);
		expect(page).toBeLessThan(Number(discovery.pages));
		discovery = yield guide({ path: guidesPath, page: page + 1 });
	}
	const template = yield cli("templates", "steps", "fullscreen");
	expect(template.frame).toBe("fullscreen");
	expect(Array.isArray(template.steps)).toBe(true);
	const found = yield cli("giphy", "search", query, "--limit", "3");
	const candidates = found.candidates as { id: string }[];
	expect(candidates.map((c) => c.id)).toEqual(clips.map((c) => `wave-${c}`));
	const ids = [];
	for (const candidate of candidates) {
		const imported = yield cli(
			"giphy",
			"import",
			candidate.id,
			"--seconds",
			"3",
		);
		expect(typeof imported.asset_id).toBe("string");
		expect(imported.duration_us).toBe(3_000_000);
		ids.push(imported.asset_id);
	}
	expect(new Set(ids).size).toBe(3);
	const inspected = yield { name: "project_inspect", args: {} };
	const proposed = yield {
		name: "command_propose",
		args: {
			revision: inspected.revision,
			commands: ids.map((asset_id, i) => ({
				type: "segment.insert",
				params: {
					asset_id,
					at_us: i * 3_000_000,
					duration_us: 3_000_000,
					to: "main",
				},
			})),
		},
	};
	expect(typeof proposed.proposal_id).toBe("string");
	const applied = yield {
		name: "command_apply",
		args: { proposal_id: proposed.proposal_id },
	};
	expect(applied.ok).toBe(true);
}

function completion(step: number, call?: Call) {
	const delta = call
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${step}`,
						type: "function",
						function: { name: call.name, arguments: JSON.stringify(call.args) },
					},
				],
			}
		: { content: "세 영상을 각각 3초씩 배치했습니다." };
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	return new Response(
		chunk({ role: "assistant", ...delta }, null) +
			chunk({}, call ? "tool_calls" : "stop") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

test("one Korean Pi prompt discovers Fishcut guidance, imports three GIPHY sources and makes one undoable 9s timeline", async () => {
	const dir = mkdtempSync("/tmp/fc-pi-production-");
	const socket = join(dir, "daemon.sock"),
		data = join(dir, "data"),
		project = join(data, "projects", "wave");
	const pi = join(dir, "pi");
	mkdirSync(pi);
	let queries = 0;
	const downloaded: string[] = [];
	let failure: unknown;
	const model = storyboard();
	let turn = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			try {
				const url = new URL(req.url);
				if (url.pathname === "/v1/gifs/search") {
					expect(url.searchParams.get("q")).toBe(query);
					expect(url.searchParams.get("api_key")).toBe("synthetic");
					expect(url.searchParams.get("limit")).toBe("3");
					queries++;
					return Response.json({
						data: clips.map((c) => ({
							id: `wave-${c}`,
							title: `Wave ${c}`,
							username: "fixture",
							url: `https://giphy.com/gifs/wave-${c}`,
							images: { original: { mp4: `${url.origin}/clips/${c}` } },
						})),
					});
				}
				if (url.pathname.startsWith("/clips/")) {
					const file = url.pathname.slice("/clips/".length);
					expect(clips).toContain(file);
					downloaded.push(file);
					return new Response(
						Bun.file(
							join(
								root,
								`scripts/proof/bench/compositor/fixtures/clip-${file}.mp4`,
							),
						),
						{ headers: { "content-type": "video/mp4" } },
					);
				}
				expect(url.pathname).toBe("/v1/chat/completions");
				const body = await req.json();
				if (turn === 0) {
					const instructions = body.messages
						.filter((message: { role: string }) =>
							["system", "developer"].includes(message.role),
						)
						.flatMap((message: { content: string | { text: string }[] }) =>
							typeof message.content === "string"
								? [message.content]
								: message.content.map((part) => part.text),
						)
						.join("\n");
					const canonical = readFileSync(
						join(root, ".agents/skills/fishcut/SKILL.md"),
						"utf8",
					).trim();
					expect(instructions).toContain(canonical);
					expect(instructions).toContain("giphy search and giphy import");
				}
				expect(
					body.messages.some(
						(m: { role: string; content: unknown }) =>
							m.role === "user" && JSON.stringify(m.content).includes(prompt),
					),
				).toBe(true);
				const names = body.tools.map(
					(t: { function: { name: string } }) => t.function.name,
				);
				expect(names).toContain("fishcut_guide");
				expect(names).toContain("fishcut_cli");
				let output: Result = {};
				if (turn > 0) {
					const last = body.messages.at(-1);
					expect(last.role).toBe("tool");
					output = JSON.parse(last.content);
					expect(output.ok).toBe(true);
				}
				const next = await model.next(output);
				return completion(turn++, next.done ? undefined : next.value);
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
					baseUrl: `${server.url.origin}/v1`,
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
		...(packaged ? {} : { FISHCUT_FFMPEG_CACHE: ffmpegCache() }),
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_GIPHY: server.url.origin,
		GIPHY_API_KEY: "synthetic",
	};
	const startDaemon = () =>
		Bun.spawn([bun, "apps/server/main.ts", "--socket", socket], {
			cwd: program,
			env,
			stdout: "ignore",
			stderr: "inherit",
		});
	let daemon = startDaemon();
	async function run(...args: string[]) {
		const proc = Bun.spawn([bun, "apps/cli/main.ts", ...args, "--json"], {
			cwd: program,
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (code) throw Error(stdout + stderr);
		return JSON.parse(stdout);
	}
	async function connection() {
		const file = join(data, "daemon.json");
		for (let i = 0; i < 250 && !(await Bun.file(file).exists()); i++)
			await Bun.sleep(40);
		return JSON.parse(readFileSync(file, "utf8")) as {
			url: string;
			token: string;
		};
	}
	try {
		let { url, token } = await connection();
		const {
			project: { id },
		} = await run("create", project, "--name", "Wave");
		const api = async (path: string, body?: object) => {
			const res = await fetch(`${url}/api/projects/${id}${path}`, {
				method: body ? "POST" : "GET",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: body && JSON.stringify(body),
			});
			if (!res.ok) throw Error(await res.text());
			return res.json();
		};
		await api("/agent/prompt", { text: prompt, model: "local/fixture" });
		const deadline = Date.now() + 45_000;
		let state: PiAgentState;
		do {
			state = (await api("/agent")).agent;
			if (failure) throw failure;
			if (!state.running) break;
			await Bun.sleep(60);
		} while (Date.now() < deadline);
		expect(state.running).toBe(false);
		expect(state.error).toBeNull();
		expect(state.messages.at(-1)?.text).toBe(
			"세 영상을 각각 3초씩 배치했습니다.",
		);
		expect(queries).toBe(1);
		expect(downloaded).toEqual(clips);
		const final = await api("");
		const segments = final.doc.tracks.flatMap(
			(t: { segments: unknown[] }) => t.segments,
		);
		expect(
			segments.map((s: { at_us: number; duration_us: number }) => [
				s.at_us,
				s.duration_us,
			]),
		).toEqual([
			[0, 3_000_000],
			[3_000_000, 3_000_000],
			[6_000_000, 3_000_000],
		]);
		for (const [i, segment] of segments.entries()) {
			const asset = final.doc.assets.find(
				(a: { id: string }) => a.id === segment.asset_id,
			);
			expect(asset.provenance).toMatchObject({
				provider: "giphy",
				params: {
					id: `wave-${clips[i]}`,
					provider: "giphy",
					rights_status: "unverified",
					source_url: `https://giphy.com/gifs/wave-${clips[i]}`,
					requested_duration_us: 3_000_000,
				},
			});
			expect(asset.props.duration_us).toBe(3_000_000);
			expect(await Bun.file(join(project, asset.source.path)).exists()).toBe(
				true,
			);
		}
		await run("--project", project, "undo");
		const undone = await api("");
		expect(
			undone.doc.tracks.flatMap((t: { segments: unknown[] }) => t.segments),
		).toHaveLength(0);
		expect(undone.doc.assets.length).toBe(final.doc.assets.length);
		expect(undone.project.redo.length).toBe(1);
		daemon.kill("SIGTERM");
		await daemon.exited;
		daemon = startDaemon();
		({ url, token } = await connection());
		await run("open", project);
		const replay: PiAgentState = (await api("/agent")).agent;
		expect(replay.messages).toEqual(state.messages);
		expect(replay.actions).toEqual(state.actions);
		const activities = replay.actions ?? [];
		expect(
			activities.filter(
				(a) => a.operation === "giphy_search" && a.status === "done",
			),
		).toHaveLength(1);
		expect(
			activities.filter(
				(a) => a.operation === "giphy_import" && a.status === "done",
			),
		).toHaveLength(3);
		for (const action of activities) {
			expect(Object.keys(action).sort()).toEqual(
				action.operation
					? ["id", "operation", "status", "tool"]
					: ["id", "status", "tool"],
			);
			expect(action.id).toMatch(/^[a-f0-9]{32}$/);
		}
		expect(JSON.stringify(activities)).not.toContain(dir);
	} finally {
		daemon.kill("SIGTERM");
		await daemon.exited;
		server.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}, 60_000);
