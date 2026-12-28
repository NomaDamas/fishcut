// Stand-in for the Fishcut daemon (the real one is apps/server) in the harness's own tests: the same start contract as tests/stub-daemon.ts
// (--socket, --port, --data-dir; GET /health on the port and on a 0600 Unix socket), plus a sample page with a
// draggable clip and a tiny document the page edits, so the web e2e harness has something real to drive.
//
//   GET  /              the sample page (page.html)
//   GET  /api/document  { document: { tracks: [{ id, segments: [{ id, startUs, durationUs }] }] }, undoDepth }
//   POST /api/move      { id, startUs } -> moves the segment, one undo entry per call
//   POST /api/undo      -> restores the segment before the last move
//
// SAMPLE_FAULT plants a bug so the harness tests can see it caught:
//   dom      the page never moves the clip on screen (the request still goes out)
//   state    the daemon answers /api/move but keeps the old document
//   undo     /api/undo restores a start 10 ms off
//   console  the page logs a console error on load
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		socket: { type: "string" },
		port: { type: "string" },
		"data-dir": { type: "string" },
	},
});

const fault = process.env.SAMPLE_FAULT ?? "";
if (fault && !["dom", "state", "undo", "console"].includes(fault)) {
	console.error(`unknown SAMPLE_FAULT '${fault}'`);
	process.exit(2);
}

interface Segment {
	id: string;
	startUs: number;
	durationUs: number;
}
interface Doc {
	tracks: { id: string; segments: Segment[] }[];
}

const initial = (): Doc => ({
	tracks: [
		{
			id: "track-1",
			segments: [{ id: "clip-1", startUs: 1_000_000, durationUs: 2_000_000 }],
		},
	],
});
let doc = initial();
const undo: Doc[] = [];

const view = () => ({ document: doc, undoDepth: undo.length });
const bad = (message: string) =>
	Response.json({ error: message }, { status: 400 });

async function fetchHandler(req: Request): Promise<Response> {
	const { pathname } = new URL(req.url);
	if (req.method === "GET" && pathname === "/health")
		return Response.json({ buildId: "sample-e2e" });
	if (req.method === "GET" && pathname === "/") {
		const html = await Bun.file(join(import.meta.dir, "page.html")).text();
		return new Response(html.replace("__SAMPLE_FAULT__", fault), {
			headers: { "content-type": "text/html; charset=utf-8" },
		});
	}
	if (req.method === "GET" && pathname === "/favicon.ico")
		return new Response(null, { status: 204 });
	if (req.method === "GET" && pathname === "/api/document")
		return Response.json(view());
	if (req.method === "POST" && pathname === "/api/move") {
		const body = (await req.json()) as { id?: string; startUs?: number };
		const segment = doc.tracks[0]?.segments.find((s) => s.id === body.id);
		if (!segment) return bad(`no segment ${body.id}`);
		if (!Number.isSafeInteger(body.startUs) || (body.startUs ?? -1) < 0)
			return bad("startUs must be a non-negative integer (microseconds)");
		if (fault !== "state") {
			undo.push(structuredClone(doc));
			segment.startUs = body.startUs as number;
		}
		return Response.json(view());
	}
	if (req.method === "POST" && pathname === "/api/undo") {
		const previous = undo.pop();
		if (previous) {
			doc = previous;
			if (fault === "undo" && doc.tracks[0]?.segments[0])
				doc.tracks[0].segments[0].startUs += 10_000;
		}
		return Response.json(view());
	}
	return new Response("not found", { status: 404 });
}

Bun.serve({
	hostname: "127.0.0.1",
	port: Number(values.port),
	fetch: fetchHandler,
});
if (values.socket) {
	Bun.serve({ unix: values.socket, fetch: fetchHandler });
	chmodSync(values.socket, 0o600);
}
