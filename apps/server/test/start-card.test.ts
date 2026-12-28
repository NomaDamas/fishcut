// Starting a project from a template card (#774) against an in-process daemon over its Unix socket: the start
// command of `startCommands` is ONE history entry, the document records the card's frame and style (doc.style, which
// `style check` then uses without ?style=), and the projects list keeps the opening order the continue row reads
// (last opened is last).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	findFrame,
	findStyle,
	startCommands,
} from "../../../packages/core/templates/index.ts";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };
async function call(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}

beforeAll(() => {
	root = mkdtempSync(join("/tmp", "fc-start."));
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
});
afterAll(async () => {
	await daemon?.stop();
	rmSync(root, { recursive: true, force: true });
});

async function newProject(name: string): Promise<string> {
	const r = await call("/api/projects/open", {
		path: join(root, name),
		create: true,
		name,
	});
	expect(r.status).toBe(200);
	return r.body.project.id;
}

// covers(command): start-template-card
describe("starting from a template card", () => {
	test("one history entry records the frame and the style; style check then needs no ?style=", async () => {
		const frame = findFrame("letterbox");
		const style = findStyle("post-story");
		if (!frame || !style) throw new Error("template data missing");
		const id = await newProject("first-card");
		const start = startCommands(frame, style);
		const applied = await call(`/api/projects/${id}/apply`, {
			commands: start.commands,
			label: start.label,
		});
		expect(applied.status).toBe(200);
		const got = (await call(`/api/projects/${id}`)).body;
		expect(got.doc.frame).toBe("letterbox");
		expect(got.doc.script.lines).toEqual([]);
		expect(got.project.undo).toHaveLength(1);
		expect(got.project.undo[0].label).toBe("레터박스 화면 틀로 시작");
		expect(got.project.frame).toBe("letterbox");
		// the card's style is in the document and the project list (#774)
		expect(got.doc.style).toBe("post-story");
		expect(got.project.style).toBe("post-story");
		// letterbox fits four styles, so before doc.style this was style_not_found
		const check = await call(`/api/projects/${id}/style-check`);
		expect(check.status).toBe(200);
		expect(check.body.report.style).toBe("post-story");
		const other = await call(`/api/projects/${id}/style-check?style=dev-demo`);
		expect(other.body.report.style).toBe("dev-demo");
	});

	test("a style that does not fit the frame is refused and leaves no entry", async () => {
		const frame = findFrame("post-app");
		const style = findStyle("post-story");
		if (!frame || !style) throw new Error("template data missing");
		const id = await newProject("misfit");
		const start = startCommands(frame, style);
		const applied = await call(`/api/projects/${id}/apply`, {
			commands: start.commands,
			label: start.label,
		});
		expect(applied.status).toBeGreaterThanOrEqual(400);
		const got = (await call(`/api/projects/${id}`)).body;
		expect(got.project.undo).toHaveLength(0);
		expect(got.doc.style).toBeUndefined();
	});

	test("the projects list is in opening order, so the last one opened is the continue row's first", async () => {
		const list = (await call("/api/projects")).body.projects as {
			id: string;
			name: string;
			base_revision?: string;
			history_save_error?: string | null;
			history_warning?: string | null;
			draft_write_error?: string | null;
			media_link_error?: string | null;
			draft_holder_error?: string | null;
			can_undo?: boolean;
			can_redo?: boolean;
			undo?: unknown[];
			redo?: unknown[];
			gesture?: unknown;
		}[];
		const names = list.map((p) => p.name);
		expect(names.indexOf("first-card")).toBeLessThan(names.indexOf("misfit"));
		const card = list.find((p) => p.name === "first-card");
		if (!card) throw new Error("first-card missing from project list");
		expect(card).not.toHaveProperty("base_revision");
		expect(card).not.toHaveProperty("history_save_error");
		expect(card).not.toHaveProperty("history_warning");
		expect(card).not.toHaveProperty("draft_write_error");
		expect(card).not.toHaveProperty("media_link_error");
		expect(card).not.toHaveProperty("draft_holder_error");
		expect(card).not.toHaveProperty("can_undo");
		expect(card).not.toHaveProperty("can_redo");
		expect(card).not.toHaveProperty("undo");
		expect(card).not.toHaveProperty("redo");
		expect(card).not.toHaveProperty("gesture");
		const full = (await call(`/api/projects/${card.id}`)).body;
		expect(full.project.undo).toHaveLength(1);
		expect(full.project.base_revision).toBeString();
	});
});
