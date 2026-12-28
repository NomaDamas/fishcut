// `GET /api/image-styles` and `POST /api/image-styles/prompt` (#1616): the 그림체 picker's list and the prompt the
// desktop Codex panel sends. The prompt is imageStylePrompt's own text, so these tests compare with that function and
// carry no copy of a preset.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { IMAGE_STYLES } from "@fishcut/core/templates";
import { imageStylePrompt } from "@fishcut/core/templates/image-style";
import { Daemon } from "../src/daemon.ts";

const root = mkdtempSync(join("/tmp", "fc-imgstyles."));
let daemon: Daemon;
let token = "";
const call = (path: string, body?: unknown) =>
	fetch(`${daemon.url}${path}`, {
		method: body === undefined ? "GET" : "POST",
		headers: {
			authorization: `Bearer ${token}`,
			...(body === undefined ? {} : { "content-type": "application/json" }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});

beforeAll(() => {
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: join(root, "web"),
		gitSha: "test",
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
});
afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

test("the list has every preset in the registry's order with its names and color swatches, and no prompt text", async () => {
	const res = await call("/api/image-styles");
	expect(res.status).toBe(200);
	const body = (await res.json()) as {
		ok: boolean;
		styles: {
			id: string;
			label: string;
			label_en: string;
			palette: string | null;
			swatches: string[];
			preview_url: string | null;
			prompt?: string;
		}[];
	};
	expect(body.styles.map((s) => s.id)).toEqual(IMAGE_STYLES.map((s) => s.id));
	expect(body.styles.length).toBeGreaterThan(0);
	for (const [i, s] of body.styles.entries()) {
		expect(s.label).toBe(IMAGE_STYLES[i]?.label as string);
		expect(s.label_en).toBe(IMAGE_STYLES[i]?.label_en as string);
		expect(s.swatches.length).toBeGreaterThan(0);
		for (const c of s.swatches) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
		expect(s.prompt).toBeUndefined();
		expect(s.preview_url).toBe(
			IMAGE_STYLES[i]?.preview ? `/api/image-styles/${s.id}/preview` : null,
		);
	}
});

test("a preset's preview picture is served as WebP; one without a preview and an unknown id are 404", async () => {
	let served = 0;
	for (const style of IMAGE_STYLES) {
		const res = await call(`/api/image-styles/${style.id}/preview`);
		if (!style.preview) {
			expect(res.status).toBe(404);
			continue;
		}
		served++;
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/webp");
		const bytes = new Uint8Array(await res.arrayBuffer());
		expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
		expect(String.fromCharCode(...bytes.slice(8, 12))).toBe("WEBP");
	}
	expect(served).toBe(IMAGE_STYLES.filter((s) => s.preview).length);
	expect((await call("/api/image-styles/nope/preview")).status).toBe(404);
});

test("the prompt route returns imageStylePrompt's text for every preset", async () => {
	for (const style of IMAGE_STYLES) {
		const res = await call("/api/image-styles/prompt", {
			style: style.id,
			scene: "a fish on a bike",
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { prompt: string; style: string };
		expect(body.style).toBe(style.id);
		expect(body.prompt).toBe(imageStylePrompt(style.id, "a fish on a bike"));
		expect(body.prompt).toContain("Scene: a fish on a bike");
	}
});

test("an unknown preset, a missing scene and a too long prompt are 400 bad_params", async () => {
	const unknown = await call("/api/image-styles/prompt", {
		style: "nope",
		scene: "x",
	});
	expect(unknown.status).toBe(400);
	const unknownBody = (await unknown.json()) as {
		error: { code: string; message: string };
	};
	expect(unknownBody.error.code).toBe("bad_params");
	expect(unknownBody.error.message).toContain("unknown image style");
	for (const body of [
		{ style: IMAGE_STYLES[0]?.id },
		{ style: IMAGE_STYLES[0]?.id, scene: "  " },
		{ scene: "x" },
		{ style: IMAGE_STYLES[0]?.id, scene: "x".repeat(4000) },
	]) {
		const res = await call("/api/image-styles/prompt", body);
		expect(res.status).toBe(400);
	}
});

test("a request without the token is refused", async () => {
	const res = await fetch(`${daemon.url}/api/image-styles`);
	expect(res.status).not.toBe(200);
});
