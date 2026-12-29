// Whether a 프로젝트 포스터 can still come (#2660): a row holds its picture's place until nothing will.
import { afterEach, expect, spyOn, test } from "bun:test";
import { clearPosterCache } from "../src/entities/project/model/poster-cache.ts";
import { useRenderedPoster } from "../src/entities/project/model/use-rendered-poster.ts";
import { daemon, type PosterAnswer } from "../src/shared/api/index.ts";
import { runHook, until } from "./run-hook.ts";

const opened: { end(): void }[] = [];
let spied: { mockRestore(): void } | undefined;
afterEach(() => {
	for (const one of opened.splice(0)) one.end();
	spied?.mockRestore();
	clearPosterCache();
});

/** The hook of a row whose element is in view (with no IntersectionObserver it counts as seen). */
function row(url: string | undefined) {
	const page = runHook(() => useRenderedPoster(url));
	opened.push(page);
	page.now().ref({} as HTMLElement);
	return page;
}

const answering = (answer: () => Promise<PosterAnswer>) => {
	spied = spyOn(daemon, "poster").mockImplementation(answer);
};
const address = (name: string) => `/api/projects/${name}/poster?base=instance`;

test("with no address there is nothing to wait for", () => {
	expect(row(undefined).now().waiting).toBe(false);
});

test("a place is held until the picture comes", async () => {
	let drawn = false;
	answering(async () =>
		drawn
			? { state: "ready", blob: new Blob(["poster"]) }
			: { state: "pending", retryMs: 1 },
	);
	const page = row(address("drawn"));
	expect(page.now().waiting).toBe(true);
	drawn = true;
	await until(() => page.now().src !== null, "the picture");
	expect(page.now().waiting).toBe(false);
});

test("an answer already in is known at once by a row that comes back", async () => {
	for (const [name, answer, picture] of [
		["kept", { state: "ready", blob: new Blob(["poster"]) }, true],
		["empty", { state: "none" }, false],
	] as const) {
		answering(async () => answer as PosterAnswer);
		const first = row(address(name));
		await until(() => first.now().waiting === false, name);
		// the first render, before it is in view and before any answer of its own
		const again = runHook(() => useRenderedPoster(address(name)));
		opened.push(again);
		expect(again.now().waiting).toBe(false);
		expect(again.now().src !== null).toBe(picture);
		spied?.mockRestore();
	}
});

test("nothing to show, a refusal and a draw that never ends give the place up", async () => {
	for (const [name, answer] of [
		["none", async () => ({ state: "none" }) as const],
		[
			"refused",
			async () => {
				throw new Error("poster: unexpected answer 500");
			},
		],
		["never", async () => ({ state: "pending", retryMs: 0 }) as const],
	] as const) {
		answering(answer);
		const page = row(address(name));
		expect(page.now().waiting).toBe(true);
		await until(() => page.now().waiting === false, name);
		expect(page.now().src).toBeNull();
		spied?.mockRestore();
	}
});
