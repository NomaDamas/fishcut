// The example posters a skill brings itself (#2500): what `GET /api/skills/manage` lists and `GET /api/skills/poster` answers.
import { afterAll, expect, test } from "bun:test";
import {
	copyFileSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import { ensureBundledSkills } from "../src/bundled-skills.ts";
import { type RouteContext, route } from "../src/routes.ts";
import { changeSkill } from "../src/skill-management.ts";

const root = mkdtempSync(join(tmpdir(), "fc-skill-posters-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const jpeg = (last: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, last]);
const base = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
const look = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
if (!base || !look) throw new Error("missing built-in template");

/** A person's own template skill with one script style per name. */
function template(dataDir: string, name: string, styles: string[]): string {
	const dir = join(dataDir, "skills", name);
	for (const kind of ["frames", "styles", "posters"])
		mkdirSync(join(dir, "assets", kind), { recursive: true });
	writeFileSync(
		join(dir, "SKILL.md"),
		`---\nname: ${name}\ndescription: own template\n---\n`,
	);
	writeFileSync(
		join(dir, "assets/frames", `${name}.json`),
		JSON.stringify({ ...base, id: name, default_style: styles[0] }),
	);
	for (const id of styles)
		writeFileSync(
			join(dir, "assets/styles", `${id}.json`),
			JSON.stringify({ ...look, id, frame: name, frames: undefined }),
		);
	return join(dir, "assets/posters");
}

function client(dataDir: string) {
	const ctx = { jobs: { dataDir } } as RouteContext;
	const get = (path: string, remote = false) =>
		route(
			new Request(`http://localhost${path}`),
			ctx,
			!remote,
			remote,
			!remote,
		);
	const posters = async (name: string) => {
		const { skills } = (await (await get("/api/skills/manage")).json()) as {
			skills: { name: string; posters: Record<string, string> }[];
		};
		return skills.find((skill) => skill.name === name)?.posters ?? {};
	};
	return { get, posters };
}

test("a skill's own poster is listed, served, and gets a new address when it changes", async () => {
	const dataDir = join(root, "own");
	const folder = template(dataDir, "my-frame", ["mine", "plain"]);
	writeFileSync(join(folder, "mine.jpg"), jpeg(1));
	const { get, posters } = client(dataDir);

	const first = await posters("my-frame");
	expect(Object.keys(first)).toEqual(["mine"]);
	const res = await get(first.mine as string);
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toBe("image/jpeg");
	expect(res.headers.get("content-security-policy")).toContain("sandbox");
	expect(Buffer.from(await res.arrayBuffer())).toEqual(jpeg(1));

	writeFileSync(join(folder, "mine.jpg"), Buffer.concat([jpeg(2), jpeg(3)]));
	expect((await posters("my-frame")).mine).not.toBe(first.mine);

	// turned off, the skill leaves the template catalog but its row still has the picture
	changeSkill(dataDir, "my-frame", "disable");
	const off = (await posters("my-frame")).mine;
	expect((await get(off as string)).status).toBe(200);
});

test("the copy the app wrote is not the skill's own poster, a replaced one is", async () => {
	const dataDir = join(root, "bundled");
	ensureBundledSkills(dataDir);
	const { posters } = client(dataDir);
	expect(await posters("letterbox")).toEqual({});
	// explainer's picture is of canvas: 전체 화면 must not show it as its own
	expect(await posters("fullscreen")).toEqual({});
	writeFileSync(
		join(dataDir, "skills/letterbox/assets/posters/dev-demo.jpg"),
		jpeg(1),
	);
	expect(Object.keys(await posters("letterbox"))).toEqual(["dev-demo"]);
});

test("links, other files and paths out of the folder are never served", async () => {
	const dataDir = join(root, "bad");
	const styles = ["soft", "hard", "text", "real"];
	const folder = template(dataDir, "my-frame", styles);
	const outside = join(root, "outside.jpg");
	writeFileSync(outside, jpeg(1));
	symlinkSync(outside, join(folder, "soft.jpg"));
	linkSync(outside, join(folder, "hard.jpg"));
	writeFileSync(join(folder, "text.jpg"), "<svg onload=alert(1)>");
	writeFileSync(join(folder, "real.jpg"), jpeg(1));
	copyFileSync(outside, join(dataDir, "skills/my-frame/secret.jpg"));
	const { get, posters } = client(dataDir);
	const listed = await posters("my-frame");
	expect(Object.keys(listed).sort()).toEqual(["real", "text"]);
	const ask = async (style: string, name = "my-frame") =>
		(await get(`/api/skills/poster?${new URLSearchParams({ name, style })}`))
			.status;
	expect(await ask("real")).toBe(200);
	for (const style of ["soft", "hard", "text", "", "none", "../../secret"])
		expect([style, await ask(style)]).toEqual([style, 404]);
	expect(await ask("real", "..")).toBe(400);
	expect(await ask("real", "missing")).toBe(404);
	expect((await get(listed.real as string, true)).status).toBe(403);

	// a linked poster folder is not the skill's
	rmSync(folder, { recursive: true });
	mkdirSync(join(root, "elsewhere"));
	writeFileSync(join(root, "elsewhere/real.jpg"), jpeg(1));
	symlinkSync(join(root, "elsewhere"), folder);
	expect(await posters("my-frame")).toEqual({});
	expect(await ask("real")).toBe(404);
});
