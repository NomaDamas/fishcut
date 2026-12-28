// `GET /api/capcut-luts/file?path=`: the preview's way to a colour lookup file in this Mac's CapCut files (a made-up
// "User Data" tree here). Only a table file under that folder answers.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Daemon } from "../src/daemon.ts";
import { importLookup, resolveLookup } from "../src/project-lut.ts";

const root = mkdtempSync(join("/tmp", "fc-luts."));
const userData = join(root, "User Data");
let daemon: Daemon;
let token = "";
const saved = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
const api = (rel: string) =>
	fetch(`${daemon.url}/api/capcut-luts/file?path=${encodeURIComponent(rel)}`, {
		headers: { authorization: `Bearer ${token}` },
	});

beforeAll(() => {
	mkdirSync(join(userData, "Resources/Lut/a"), { recursive: true });
	writeFileSync(join(userData, "Resources/Lut/a/a.cube"), "LUT_3D_SIZE 2\n");
	writeFileSync(join(root, "secret.cube"), "no");
	mkdirSync(join(userData, "Projects/com.lveditor.draft/d"), {
		recursive: true,
	});
	writeFileSync(
		join(userData, "Projects/com.lveditor.draft/d/draft_cover.png"),
		"cover",
	);
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = userData;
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
	if (saved === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = saved;
	rmSync(root, { recursive: true, force: true });
});

test("a table under User Data is served; a missing one, a climbing path and a file outside are 404", async () => {
	const ok = await api("Resources/Lut/a/a.cube");
	expect(ok.status).toBe(200);
	expect(await ok.text()).toBe("LUT_3D_SIZE 2\n");
	for (const rel of [
		"Resources/Lut/none.cube",
		"../secret.cube",
		"Projects/com.lveditor.draft/d/draft_cover.png",
		join(root, "secret.cube"),
		"",
	])
		expect((await api(rel)).status).toBe(404);
});

test("project LUTs are immutable, validated and confined to the project", () => {
	const dir = join(root, "project");
	const text = "LUT_3D_SIZE 2\n" + "0 0 0\n".repeat(8);
	expect(() => importLookup(dir, "broken")).toThrow();
	const path = importLookup(dir, text);
	expect(importLookup(dir, text)).toBe(path);
	expect(resolveLookup(dir, path)).toBe(join(dir, path));
	expect(resolveLookup(dir, "luts/../secret.cube")).toBeUndefined();
	writeFileSync(join(dir, path), "changed");
	expect(resolveLookup(dir, path)).toBeUndefined();
	expect(() => importLookup(dir, text)).toThrow();
	const linked = join(root, "linked");
	mkdirSync(linked);
	symlinkSync(join(dir, "luts"), join(linked, "luts"));
	expect(() => importLookup(linked, text)).toThrow();
	expect(resolveLookup(linked, path)).toBeUndefined();
});
