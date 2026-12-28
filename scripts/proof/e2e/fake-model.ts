// A model for Pi that answers what a test tells it: a local OpenAI-compatible server and the `models.json` that names it
// as the only model (`local/fixture`). No network, no key and no real model.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type ModelAnswer =
	| string
	| { readonly name: string; readonly args: object };

/** One request as the model gets it. */
export interface ModelRequest {
	readonly tools: string[];
	readonly messages: { readonly role: string; readonly content: unknown }[];
	/** The text of the last message: what the person wrote, or what a tool answered. */
	readonly last: { readonly role: string; readonly text: string };
}

const textOf = (content: unknown): string =>
	typeof content === "string"
		? content
		: Array.isArray(content)
			? content.map((part) => part?.text ?? "").join("")
			: "";

function stream(answer: ModelAnswer): Response {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const call = typeof answer === "string" ? undefined : answer;
	const output = call
		? {
				tool_calls: [
					{
						index: 0,
						id: `call_${crypto.randomUUID()}`,
						type: "function",
						function: { name: call.name, arguments: JSON.stringify(call.args) },
					},
				],
			}
		: { content: answer };
	return new Response(
		chunk({ role: "assistant", ...output }, null) +
			chunk({}, call ? "tool_calls" : "stop") +
			"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	);
}

/** Start it and point the Pi folder `piDir` (`PI_CODING_AGENT_DIR`) at it. `requests` holds every request, in order. */
export function startFakeModel(
	piDir: string,
	answer: (request: ModelRequest) => ModelAnswer | Promise<ModelAnswer>,
) {
	const requests: ModelRequest[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const body = (await req.json()) as {
				tools?: { function: { name: string } }[];
				messages: ModelRequest["messages"][number][];
			};
			const last = body.messages.at(-1);
			if (!last) throw new Error("a request without messages");
			const request: ModelRequest = {
				tools: (body.tools ?? []).map((t) => t.function.name),
				messages: body.messages,
				last: { role: last.role, text: textOf(last.content) },
			};
			requests.push(request);
			return stream(await answer(request));
		},
	});
	mkdirSync(piDir, { recursive: true });
	writeFileSync(
		join(piDir, "models.json"),
		JSON.stringify({
			providers: {
				local: {
					baseUrl: `${server.url.origin}/v1`,
					api: "openai-completions",
					apiKey: "fixture",
					models: [{ id: "fixture", input: ["text", "image"] }],
				},
			},
		}),
	);
	return { requests, stop: () => server.stop(true) };
}
