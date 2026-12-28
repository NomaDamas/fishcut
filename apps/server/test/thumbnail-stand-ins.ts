// Stand-ins for the two outside things the card-picture fetch needs (glossary 후보 썸네일, #2229): a yt-dlp that is an
// executable script (it logs every call and answers from a plan file the test rewrites), and a picture server that is a
// function (it logs every request and answers from a table). No network is touched, and no real address of a platform
// appears: the addresses are made up, on the platforms' real picture host suffixes so the daemon's own checks run.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A 1x1 PNG, a minimal JPEG start and a minimal WebP header: what the daemon sniffs, nothing more. */
export const PNG = new Uint8Array(
	Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
		"base64",
	),
);
export const JPEG = new Uint8Array([
	0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1,
]);
export const WEBP = new Uint8Array([
	...Buffer.from("RIFF"),
	0x1a,
	0,
	0,
	0,
	...Buffer.from("WEBPVP8 "),
]);

export interface ToolPlan {
	/** What it prints on stdout (one line). */
	out?: string;
	/** What it prints on stderr. */
	err?: string;
	code?: number;
	/** Wait before answering. */
	delayMs?: number;
}
export interface ToolCall {
	at: number;
	args: string[];
}

/** An executable named like yt-dlp. `plan` answers per link (the last argument); `fallback` for any other link. */
export function fakeYtDlp(dir: string) {
	mkdirSync(dir, { recursive: true });
	const program = join(dir, "yt-dlp");
	const log = join(dir, "calls.jsonl");
	const planFile = join(dir, "plan.json");
	writeFileSync(log, "");
	writeFileSync(planFile, JSON.stringify({ links: {}, fallback: {} }));
	writeFileSync(
		program,
		`#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ at: Date.now(), args }) + "\\n");
const plan = JSON.parse(readFileSync(${JSON.stringify(planFile)}, "utf8"));
const mine = plan.links[args[args.length - 1]] ?? plan.fallback;
if (mine.delayMs) await Bun.sleep(mine.delayMs);
if (mine.err) process.stderr.write(mine.err);
if (mine.out !== undefined) process.stdout.write(mine.out + "\\n");
process.exit(mine.code ?? 0);
`,
	);
	chmodSync(program, 0o755);
	const write = (links: Record<string, ToolPlan>, fallback: ToolPlan) =>
		writeFileSync(planFile, JSON.stringify({ links, fallback }));
	return {
		program,
		/** The same answer for every link. */
		always(plan: ToolPlan) {
			write({}, plan);
		},
		/** An answer per link (the normalized link yt-dlp is given), and one for any other. */
		perLink(links: Record<string, ToolPlan>, fallback: ToolPlan = {}) {
			write(links, fallback);
		},
		calls(): ToolCall[] {
			return readFileSync(log, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as ToolCall);
		},
	};
}

export interface ImageReply {
	status?: number;
	headers?: Record<string, string>;
	body?: Uint8Array | string;
	/** A body that goes on past this many bytes without saying so (a server that lies about its length). */
	endless?: boolean;
}
export interface ImageRequest {
	url: string;
	init: RequestInit;
}

/** A picture server as a `fetch`: `replies[url]` answers a request for that address; any other address is a 404. */
export function fakePictureServer(replies: Record<string, ImageReply> = {}) {
	const requests: ImageRequest[] = [];
	const table = new Map(Object.entries(replies));
	const fetch = async (url: string, init: RequestInit): Promise<Response> => {
		requests.push({ url, init });
		const reply = table.get(url);
		if (!reply) return new Response("not found", { status: 404 });
		const headers = new Headers(reply.headers);
		if (reply.endless) {
			let sent = 0;
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					controller.enqueue(new Uint8Array(512 * 1024).fill(0xff));
					sent += 512 * 1024;
					if (sent > 64 * 1024 * 1024) controller.close();
				},
			});
			return new Response(stream, { status: reply.status ?? 200, headers });
		}
		return new Response((reply.body ?? PNG) as BodyInit, {
			status: reply.status ?? 200,
			headers,
		});
	};
	return {
		fetch,
		requests,
		set(url: string, reply: ImageReply) {
			table.set(url, reply);
		},
	};
}

/** Waits until `check` is true (polling), or fails the test after `ms`. */
export async function until(
	check: () => boolean | Promise<boolean>,
	what: string,
	ms = 10_000,
): Promise<void> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await Bun.sleep(15);
	}
	throw new Error(`timed out waiting for ${what}`);
}
