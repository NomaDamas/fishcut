// Shared JSON request decoding and success responses for daemon HTTP routes.
import { ACTORS, type Actor, type CommandInput } from "@fishcut/core/commands";
import type { Json } from "@fishcut/core/kernel";
import { apiError, badRequest } from "./errors.ts";

export type Body = { readonly [key: string]: Json };

/** A JSON request body is read into memory: it may not be larger than this (uploads stream to disk instead). */
export const MAX_JSON_BODY_BYTES = 32 * 1024 * 1024;

const arrivals = new WeakMap<Request, () => void>();

/** Runs `check` once the whole JSON body of `req` is in: the Mac may turn a device off while its request arrives. */
export function checkOnArrival(req: Request, check: () => void): void {
	arrivals.set(req, check);
}

async function boundedText(
	req: Request,
	maxBytes = MAX_JSON_BODY_BYTES,
): Promise<string> {
	const tooBig = () =>
		apiError(
			413,
			"body_too_large",
			`a JSON request body may hold at most ${maxBytes} bytes`,
		);
	const declared = Number(req.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) throw tooBig();
	if (!req.body) return "";
	const decoder = new TextDecoder();
	let text = "";
	let bytes = 0;
	for await (const chunk of req.body) {
		bytes += chunk.byteLength;
		if (bytes > maxBytes) throw tooBig();
		text += decoder.decode(chunk, { stream: true });
	}
	arrivals.get(req)?.();
	return text + decoder.decode();
}

/** Bodies already read, by request: a handler and `draftTurnOf` read the same one, once and bounded. */
const readBodies = new WeakMap<Request, Promise<Body>>();

export function readBody(req: Request): Promise<Body> {
	const known = readBodies.get(req);
	if (known) return known;
	const body = parseBody(req);
	readBodies.set(req, body);
	return body;
}

export async function parseBody(
	req: Request,
	maxBytes?: number,
): Promise<Body> {
	const text = await boundedText(req, maxBytes);
	if (text.trim() === "") return {};
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw apiError(
			400,
			"bad_json",
			maxBytes === undefined
				? `request body is not JSON: ${(error as Error).message}`
				: "request body is not JSON",
		);
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw badRequest("request body must be a JSON object");
	return value as Body;
}

export function optString(body: Body, key: string): string | undefined {
	const v = body[key];
	if (v === undefined || v === null) return undefined;
	if (typeof v !== "string") throw badRequest(`"${key}" must be a string`);
	return v;
}

export const ok = (data: { [key: string]: Json | undefined }): Response =>
	Response.json({ ok: true, ...data });

/** A dynamic success response that must be read again after settings or a local service changes. */
export const okNoStore = (data: {
	[key: string]: Json | undefined;
}): Response =>
	Response.json(
		{ ok: true, ...data },
		{ headers: { "cache-control": "no-store" } },
	);

export function readCommands(body: Body): CommandInput {
	const commands = body.commands;
	if (commands === undefined)
		throw apiError(
			400,
			"bad_request",
			'"commands" is required (a command or an array of commands)',
			{
				next: ["commands"],
			},
		);
	if (typeof commands !== "object" || commands === null)
		throw badRequest('"commands" must be an object or an array');
	return commands as unknown as CommandInput;
}

export function readActor(body: Body, fallback: Actor): Actor {
	const actor = optString(body, "actor") ?? fallback;
	if (!ACTORS.includes(actor as Actor))
		throw badRequest(`"actor" must be one of ${ACTORS.join(", ")}`);
	return actor as Actor;
}
