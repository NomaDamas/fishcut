// A project's card poster (#1012, #1957) before the daemon's 프로젝트 포스터 is there: an older daemon gives no
// `poster_url`, and a card that has not loaded its picture yet shows the same thing. A frame project shows its frame
// poster with its title, an empty document the blueprint cover, never an empty box. The frame's name is not on the
// poster: the card shows it in the line under (`FrameName`, #2021, #2047; where it sits is checked in the browser by
// test/videos.e2e.test.ts, step frame-name-below-poster). The rendered
// picture itself is covered by test/videos.e2e.test.ts (step rendered-poster) and apps/server/test/project-posters.test.ts;
// what a card does with each answer of the poster route (keep the picture unless the daemon says "none") is below.
import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { daemon, type ProjectSummary } from "../src/shared/api/index.ts";

const { FrameName, frameName, ProjectPoster } = await import(
	"../src/pages/projects/ui/posters.tsx"
);

const summary = (over: Partial<ProjectSummary>): ProjectSummary => ({
	id: "p1",
	name: "제목 시연 영상",
	path: "/tmp/p1",
	document_path: "/tmp/p1/document.json",
	revision: 0,
	saved_revision: 0,
	last_save_error: null,
	can_undo: false,
	can_redo: false,
	undo: [],
	redo: [],
	gesture: null,
	...over,
});

const html = (p: ProjectSummary) =>
	renderToStaticMarkup(createElement(ProjectPoster, { project: p }));

describe("ProjectPoster before a rendered picture", () => {
	test("an older daemon (no poster_url): a frame project keeps its frame poster and title, with no 틀 이름 on it", () => {
		const out = html(
			summary({ frame: "letterbox", title: ["터미널 하나로", "영상 편집"] }),
		);
		expect(out).toContain("frame-poster");
		expect(out).toContain("터미널 하나로");
		expect(out).not.toContain("rendered-poster");
		expect(out).not.toContain("레터박스");
		expect(out).not.toContain("frame-name");
	});

	test("an empty document keeps the blueprint cover with its name", () => {
		const out = html(summary({ frame: null, name: "빈 문서 영상" }));
		expect(out).toContain("blueprint-poster");
		expect(out).toContain("빈 문서 영상");
	});

	test("with a poster_url, the card shows the same poster until the picture has loaded", () => {
		const withUrl = html(
			summary({
				frame: "letterbox",
				title: ["터미널 하나로", "영상 편집"],
				poster_url: "/api/projects/p1/poster?base=x%230",
			}),
		);
		expect(withUrl).toBe(
			html(
				summary({ frame: "letterbox", title: ["터미널 하나로", "영상 편집"] }),
			),
		);
	});
});

describe("the frame's name under a card's poster (#2021)", () => {
	test("frameName is the frame's name, nothing for no frame or a frame this build does not know", () => {
		expect(frameName(summary({ frame: "letterbox" }))).toBe("레터박스");
		expect(frameName(summary({ frame: "fullscreen-top-text" }))).toBe(
			"전체 화면 + 위 고정 글",
		);
		expect(frameName(summary({ frame: null }))).toBeUndefined();
		expect(frameName(summary({}))).toBeUndefined();
		expect(frameName(summary({ frame: "from-a-newer-build" }))).toBeUndefined();
	});

	test("the 틀 이름 shows its words and is hidden from assistive technology like the poster it left", () => {
		const out = renderToStaticMarkup(
			createElement(FrameName, { name: "레터박스" }),
		);
		expect(out).toContain("레터박스");
		expect(out).toContain('aria-hidden="true"');
		expect(out).toContain("frame-name");
	});
});

describe("daemon.poster: what a card does with each answer (review of #1957)", () => {
	const realFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});
	const answer = (status: number, body: BodyInit | null, type?: string) => {
		globalThis.fetch = (async () =>
			new Response(body, {
				status,
				...(type ? { headers: { "content-type": type } } : {}),
			})) as unknown as typeof fetch;
	};
	const url = "/api/projects/p1/poster?base=x%230";

	test("200 JPEG is the picture, 202 asks again after retry_ms", async () => {
		answer(200, new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg");
		const ready = await daemon.poster(url);
		expect(ready.state).toBe("ready");
		answer(
			202,
			JSON.stringify({ ok: true, ready: false, retry_ms: 700 }),
			"application/json",
		);
		expect(await daemon.poster(url)).toEqual({
			state: "pending",
			retryMs: 700,
		});
	});

	test("only the daemon's `poster: false` means nothing to show", async () => {
		answer(
			200,
			JSON.stringify({
				ok: true,
				poster: false,
				reason: "empty",
				message: "x",
			}),
			"application/json",
		);
		expect(await daemon.poster(url)).toEqual({ state: "none" });
	});

	test("any other answer throws, so the card keeps the picture it shows", async () => {
		for (const [status, body, type] of [
			[401, JSON.stringify({ ok: false }), "application/json"],
			[404, JSON.stringify({ ok: false }), "application/json"],
			[500, "boom", "text/plain"],
			[200, JSON.stringify({ ok: true }), "application/json"],
			[200, "not json", "application/json"],
		] as const) {
			answer(status, body, type);
			await expect(daemon.poster(url)).rejects.toThrow("poster");
		}
	});
});
