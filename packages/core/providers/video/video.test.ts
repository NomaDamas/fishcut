import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelCatalog } from "../catalog.ts";
import { ComfyUiProvider } from "./comfyui.ts";
import { FalVideoProvider } from "./fal.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});
function root() {
	const p = mkdtempSync(join(tmpdir(), "fishcut-video-"));
	roots.push(p);
	return p;
}
const catalog = ModelCatalog.shipped();
function required<T>(value: T | undefined): T {
	if (value === undefined) throw new Error("missing fixture");
	return value;
}

test("fal submits once, polls supplied URLs and downloads without credentials", async () => {
	const dir = root();
	let posts = 0;
	let polls = 0;
	const server = Bun.serve({
		port: 0,
		async fetch(req) {
			const url = new URL(req.url);
			if (req.method === "POST") {
				posts++;
				expect(req.headers.get("authorization")).toBe("Key test-secret");
				expect(await req.json()).toEqual({
					prompt: "a bird",
					resolution: "720p",
					aspect_ratio: "9:16",
					duration: 5,
				});
				return Response.json({
					request_id: "job-1",
					status_url: `${url.origin}/status`,
					response_url: `${url.origin}/result`,
				});
			}
			if (url.pathname === "/status")
				return Response.json({
					status: ++polls === 1 ? "IN_PROGRESS" : "COMPLETED",
				});
			if (url.pathname === "/result")
				return Response.json({ video: { url: `${url.origin}/clip.mp4` } });
			expect(req.headers.get("authorization")).toBeNull();
			return new Response("fake-video");
		},
	});
	try {
		const p = new FalVideoProvider({
			baseUrl: server.url.origin,
			keys: () => "test-secret",
			env: { FISHCUT_API_FAKE_ONLY: "1" },
			pollMs: 1,
		});
		const result = await p.generate(
			{
				model: required(catalog.get("fal-wan-27")),
				prompt: "a bird",
				out: join(dir, "out.mp4"),
			},
			{ workDir: dir, allowPaid: true },
		);
		expect(result.bytes).toBe(10);
		expect(posts).toBe(1);
		expect(polls).toBe(2);
	} finally {
		server.stop(true);
	}
});

test("fal gate and output URL protection", async () => {
	const dir = root();
	let count = 0;
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			count++;
			const origin = new URL(req.url).origin;
			if (req.method === "POST")
				return Response.json({
					request_id: "id",
					status_url: `${origin}/status`,
					response_url: `${origin}/result`,
				});
			if (new URL(req.url).pathname === "/status")
				return Response.json({ status: "COMPLETED" });
			return Response.json({
				video: { url: "https://untrusted.example/video" },
			});
		},
	});
	try {
		const p = new FalVideoProvider({
			baseUrl: server.url.origin,
			keys: () => "secret",
			env: { FISHCUT_API_FAKE_ONLY: "1" },
			pollMs: 1,
		});
		const req = {
			model: required(catalog.get("fal-wan-27")),
			prompt: "a",
			out: join(dir, "out.mp4"),
		};
		await expect(p.generate(req, { workDir: dir })).rejects.toMatchObject({
			code: "paid_call_not_allowed",
		});
		expect(count).toBe(0);
		await expect(
			p.generate(req, { workDir: dir, allowPaid: true }),
		).rejects.toMatchObject({ code: "bad_result" });
		expect(count).toBe(3);
	} finally {
		server.stop(true);
	}
});

test("ComfyUI folder config and both local output kinds execute", async () => {
	const dir = root();
	writeFileSync(
		join(dir, "fishcut-workflow.json"),
		JSON.stringify({
			workflow: {
				"6": { class_type: "CLIPTextEncode", inputs: { text: "old" } },
				"9": { class_type: "SaveImage", inputs: {} },
			},
			prompt_node: "6",
			prompt_input: "text",
			output_node: "9",
		}),
	);
	let kind = "image";
	let posts = 0;
	const server = Bun.serve({
		port: 0,
		async fetch(req) {
			const url = new URL(req.url);
			if (url.pathname === "/object_info")
				return Response.json({ CLIPTextEncode: {}, SaveImage: {} });
			if (url.pathname === "/prompt") {
				posts++;
				const body = (await req.json()) as {
					prompt: Record<string, { inputs: { text: string } }>;
				};
				expect(body.prompt["6"]?.inputs.text).toBe("new prompt");
				return Response.json({ prompt_id: "123" });
			}
			if (url.pathname === "/history/123")
				return Response.json({
					"123": {
						outputs: {
							"9": {
								[kind === "image" ? "images" : "videos"]: [
									{
										filename: kind === "image" ? "a.png" : "a.mp4",
										type: "output",
										subfolder: "",
									},
								],
							},
						},
						status: { completed: true },
					},
				});
			return new Response("media");
		},
	});
	try {
		const p = new ComfyUiProvider({ baseUrl: server.url.origin, pollMs: 1 });
		expect(
			p.inspectModel(required(catalog.get("comfyui-image"))).supported,
		).toBe(false);
		for (kind of ["image", "video"]) {
			const discovered = p.inspectModel(
				required(catalog.get(`comfyui-${kind}`)),
				dir,
			);
			expect(discovered.supported).toBe(true);
			const out = join(dir, `out.${kind}`);
			await p.generate(
				{ model: required(discovered.entry), prompt: "new prompt", out },
				{ workDir: dir },
			);
			expect(readFileSync(out, "utf8")).toBe("media");
		}
		expect(posts).toBe(2);
	} finally {
		server.stop(true);
	}
});

test("ComfyUI rejects paid partner nodes before queueing", async () => {
	const dir = root();
	writeFileSync(
		join(dir, "fishcut-workflow.json"),
		JSON.stringify({
			workflow: { "1": { class_type: "Paid", inputs: { text: "x" } } },
			prompt_node: "1",
			prompt_input: "text",
			output_node: "1",
		}),
	);
	let posts = 0;
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			if (req.method === "POST") posts++;
			return Response.json({ Paid: { api_node: true } });
		},
	});
	try {
		const p = new ComfyUiProvider({ baseUrl: server.url.origin });
		await expect(
			p.generate(
				{
					model: required(
						p.inspectModel(required(catalog.get("comfyui-video")), dir).entry,
					),
					prompt: "x",
					out: join(dir, "out"),
				},
				{ workDir: dir },
			),
		).rejects.toMatchObject({ code: "bad_request" });
		expect(posts).toBe(0);
	} finally {
		server.stop(true);
	}
});

test("fal malformed JSON never echoes keys at any response boundary", async () => {
	const dir = root();
	const secret = "test-echo-key";
	for (const malformed of ["submit", "status", "result"]) {
		const server = Bun.serve({
			port: 0,
			fetch(req) {
				const url = new URL(req.url);
				const phase = req.method === "POST" ? "submit" : url.pathname.slice(1);
				if (phase === malformed) return new Response(secret);
				if (phase === "submit")
					return Response.json({
						request_id: "id",
						status_url: `${url.origin}/status`,
						response_url: `${url.origin}/result`,
					});
				return Response.json({ status: "COMPLETED" });
			},
		});
		try {
			const p = new FalVideoProvider({
				baseUrl: server.url.origin,
				keys: () => secret,
				pollMs: 1,
			});
			let caught: unknown;
			try {
				await p.generate(
					{
						model: required(catalog.get("fal-wan-27")),
						prompt: "x",
						out: join(dir, "out"),
					},
					{ workDir: dir, allowPaid: true },
				);
			} catch (e) {
				caught = e;
			}
			expect(caught).toMatchObject({ code: "bad_result" });
			expect(String(caught)).not.toContain(secret);
		} finally {
			server.stop(true);
		}
	}
});

test("fal paid submission refuses redirects and does not replay POST", async () => {
	const dir = root();
	let targetCalls = 0;
	const target = Bun.serve({
		port: 0,
		fetch() {
			targetCalls++;
			return Response.json({});
		},
	});
	const source = Bun.serve({
		port: 0,
		fetch() {
			return new Response(null, {
				status: 307,
				headers: { location: target.url.href },
			});
		},
	});
	try {
		const p = new FalVideoProvider({
			baseUrl: source.url.origin,
			keys: () => "test-key",
		});
		await expect(
			p.generate(
				{
					model: required(catalog.get("fal-wan-27")),
					prompt: "x",
					out: join(dir, "out"),
				},
				{ workDir: dir, allowPaid: true },
			),
		).rejects.toMatchObject({ code: "billing_unknown" });
		expect(targetCalls).toBe(0);
	} finally {
		source.stop(true);
		target.stop(true);
	}
});

test("fal rejects invalid selected options before a request and honors canceled polling", async () => {
	const dir = root();
	const abort = new AbortController();
	let calls = 0;
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			calls++;
			const origin = new URL(req.url).origin;
			if (req.method === "POST")
				return Response.json({
					request_id: "id",
					status_url: `${origin}/status`,
					response_url: `${origin}/result`,
				});
			abort.abort();
			return Response.json({ status: "IN_PROGRESS" });
		},
	});
	try {
		const p = new FalVideoProvider({
			baseUrl: server.url.origin,
			keys: () => "test-key",
			pollMs: 1,
		});
		const model = required(catalog.get("fal-wan-27"));
		await expect(
			p.generate(
				{
					model: {
						...model,
						params: { ...model.params, discovery_options: { duration: "999" } },
					},
					prompt: "x",
					out: join(dir, "out"),
				},
				{ workDir: dir, allowPaid: true },
			),
		).rejects.toMatchObject({ code: "bad_request" });
		expect(calls).toBe(0);
		await expect(
			p.generate(
				{ model, prompt: "x", out: join(dir, "out") },
				{ workDir: dir, allowPaid: true, signal: abort.signal },
			),
		).rejects.toBeInstanceOf(Error);
		expect(calls).toBe(2);
	} finally {
		server.stop(true);
	}
});
