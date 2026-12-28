// Real CLI and daemon, each data folder and socket owned by this fixture.
import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

async function run(daemon: RunningDaemon, ...args: string[]) {
	const reply = await cli(daemon.dataDir, [...args, "--json"]);
	expect(reply.code, reply.stderr || reply.stdout).toBe(0);
	return reply.json;
}

async function templates(daemon: RunningDaemon) {
	const response = await fetch("http://localhost/api/templates?skills=1", {
		unix: daemon.socket,
	});
	expect(response.status).toBe(200);
	return (await response.json()) as {
		skill_revision: string;
		skill_templates: typeof BUNDLED_TEMPLATES;
	};
}

test("a runtime skill selects a frame-local style and survives removal, restart and bundle transfer", async () => {
	const root = tempDir("fc-agent-skills.");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root);
		const skills = join(daemon.dataDir, "skills");
		const put = (path: string, contents: string) => {
			const target = join(skills, path);
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, contents);
		};
		const before = await templates(daemon);
		const name = "local-layout";
		for (const id of ["generic", name])
			put(
				`${id}/SKILL.md`,
				`---
name: ${id}
description: Test ${id}
---
Follow the directions here.`,
			);
		const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
		const style = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
		if (!frame || !style) throw new Error("Missing bundled template");
		const saveFrame = (y: number) =>
			put(
				`${name}/assets/frames/${name}.json`,
				JSON.stringify({
					...frame,
					id: name,
					regions: { ...frame.regions, screen: { ...frame.regions.screen, y } },
				}),
			);
		saveFrame(555);
		const localStyle = { ...style, frame: name, label: "Local demonstration" };
		put(`${name}/assets/styles/${style.id}.json`, JSON.stringify(localStyle));

		const list = await run(daemon, "skills", "list");
		expect(list.skills).toContainEqual({
			name: "generic",
			description: "Test generic",
		});
		expect((await run(daemon, "skills", "check")).diagnostics).toEqual([]);
		expect((await run(daemon, "skills", "check", name)).skills).toEqual([
			{ name, description: `Test ${name}` },
		]);
		const catalog = await templates(daemon);
		expect(catalog.skill_revision).not.toBe(before.skill_revision);
		expect(catalog.skill_templates.frames.map((f) => f.id)).toEqual([name]);
		expect(catalog.skill_templates.styles).toContainEqual(localStyle);

		const project = join(root, "source");
		const ambiguous = await cli(daemon.dataDir, [
			"create",
			project,
			"--style",
			style.id,
			"--json",
		]);
		expect(ambiguous.code).not.toBe(0);
		expect(ambiguous.stdout + ambiguous.stderr).toContain("--frame");
		expect(existsSync(project)).toBe(false);

		// An explicit frame bypasses CLI catalog discovery. The apply route must see this edit itself.
		saveFrame(567);
		await run(daemon, "create", project, "--frame", name, "--style", style.id);
		const subtitles = {
			type: "subtitles.build",
			params: { frame: name, style: style.id },
		};
		await run(
			daemon,
			"--project",
			project,
			"apply",
			JSON.stringify([
				{
					type: "script.set",
					params: {
						lines: [
							{ id: "first", text: "첫 번째 문장입니다." },
							{ id: "second", text: "이제 다음 이야기를 시작합니다." },
						],
					},
				},
				{ type: "script.estimate", params: {} },
				subtitles,
			]),
		);
		let electron = true;
		try {
			findElectron();
		} catch (error) {
			if (process.env.FISHCUT_E2E_REQUIRE === "1") throw error;
			electron = false;
		}
		const render = async (d: RunningDaemon, path: string) => {
			const { job } = await run(
				d,
				"--project",
				path,
				"frames",
				"--at",
				"0.2",
				"--wait",
			);
			expect(String(job.status), String(job.error ?? "render")).toBe("done");
			return new Bun.CryptoHasher("sha256")
				.update(readFileSync(join(path, job.result.files[0])))
				.digest("hex");
		};
		const beforeRender = electron ? await render(daemon, project) : undefined;
		const read = async (d: RunningDaemon, path: string) =>
			(await run(d, "--project", path, "show", "--doc")).doc;
		const source = await read(daemon, project);
		expect(source).toMatchObject({
			frame: name,
			style: style.id,
			template_snapshot: {
				frame: { id: name, regions: { screen: { y: 567 } } },
				style: { id: style.id, frame: name, label: localStyle.label },
			},
		});
		expect(JSON.stringify(source.template_snapshot)).not.toContain(root);
		renameSync(join(skills, name), join(root, "removed"));
		expect((await templates(daemon)).skill_templates.frames).toEqual([]);
		const missing = await cli(daemon.dataDir, [
			"skills",
			"check",
			name,
			"--json",
		]);
		expect(missing.code).not.toBe(0);
		await daemon.stop();
		daemon = await startDaemon(root);
		expect((await templates(daemon)).skill_templates.frames).toEqual([]);
		expect(await read(daemon, project)).toEqual(source);

		const out = await run(
			daemon,
			"--project",
			project,
			"bundle",
			"export",
			"--out",
			join(root, "test.fishcut-bundle"),
		);
		await daemon.stop();
		daemon = await startDaemon(join(root, "other"));
		const into = join(root, "imported");
		await run(daemon, "bundle", "import", out.bundle.path, "--into", into);
		expect(await read(daemon, into)).toEqual(source);
		await run(daemon, "--project", into, "apply", JSON.stringify(subtitles));
		if (beforeRender !== undefined)
			expect(await render(daemon, into)).toBe(beforeRender);
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 60000);

test("skills install copies a folder or a Git repository and refuses a second copy", async () => {
	const root = tempDir("fc-skill-install.");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root);
		const md = (name: string) =>
			`---\nname: ${name}\ndescription: Installed ${name}\n---\nSteps.\n`;
		const folder = join(root, "from", "notes");
		mkdirSync(join(folder, "references"), { recursive: true });
		writeFileSync(join(folder, "SKILL.md"), md("notes"));
		writeFileSync(join(folder, "references/guide.md"), "guide");

		const done = await run(daemon, "skills", "install", folder);
		expect(done).toMatchObject({
			name: "notes",
			description: "Installed notes",
			files: 2,
		});
		expect(
			readFileSync(
				join(daemon.dataDir, "skills/notes/references/guide.md"),
				"utf8",
			),
		).toBe("guide");
		expect((await run(daemon, "skills", "check", "notes")).skills).toEqual([
			{ name: "notes", description: "Installed notes" },
		]);
		const again = await cli(daemon.dataDir, [
			"skills",
			"install",
			folder,
			"--json",
		]);
		expect(again.code).not.toBe(0);
		expect(again.stdout + again.stderr).toContain("already installed");
		const missing = await cli(daemon.dataDir, [
			"skills",
			"install",
			join(root, "none"),
			"--json",
		]);
		expect(missing.code).not.toBe(0);

		if (Bun.which("git")) {
			// a clone's folder name is arbitrary: the installed folder takes the SKILL.md name
			const repo = join(root, "repo-with-another-name");
			mkdirSync(repo);
			writeFileSync(join(repo, "SKILL.md"), md("from-git"));
			const git = (...args: string[]) =>
				Bun.spawnSync([
					"git",
					"-C",
					repo,
					"-c",
					"user.name=t",
					"-c",
					"user.email=t@example.com",
					...args,
				]);
			expect(git("init", "--quiet").exitCode).toBe(0);
			expect(git("add", ".").exitCode).toBe(0);
			expect(git("commit", "--quiet", "-m", "skill").exitCode).toBe(0);
			const cloned = await run(daemon, "skills", "install", `file://${repo}`);
			expect(cloned.name).toBe("from-git");
			expect(existsSync(join(daemon.dataDir, "skills/from-git/.git"))).toBe(
				false,
			);
			const bad = await cli(daemon.dataDir, [
				"skills",
				"install",
				`file://${join(root, "no-repo")}`,
				"--json",
			]);
			expect(bad.code).not.toBe(0);
			expect(bad.stdout + bad.stderr).toContain("git clone failed");
		}
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 60000);

test("a renderer is approved only by an explicit local skills install", async () => {
	const root = tempDir("fc-renderer-install.");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root);
		const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
		const style = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
		if (!frame || !style) throw new Error("Missing bundled template");
		const source = 'throw new Error("installation must not run JS");';
		const name = "my-stage";
		const folder = join(root, name);
		const file = (path: string, text: string) => {
			mkdirSync(dirname(join(folder, path)), { recursive: true });
			writeFileSync(join(folder, path), text);
		};
		file("SKILL.md", `---\nname: ${name}\ndescription: 3D example\n---\n`);
		file(`assets/frames/${name}.json`, JSON.stringify({ ...frame, id: name }));
		file(
			`assets/styles/${style.id}.json`,
			JSON.stringify({ ...style, frame: name }),
		);
		file("scripts/renderer.js", source);

		const attempted = await fetch(`${daemon.url}/api/skills/install`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${daemon.token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ folder, allow_renderer: true }),
		});
		expect(attempted.status).toBe(403);
		expect(await attempted.json()).toMatchObject({
			error: { code: "socket_only" },
		});
		const invalid = await fetch("http://localhost/api/skills/install", {
			unix: daemon.socket,
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, allow_renderer: "true" }),
		});
		expect(invalid.status).toBe(400);
		const list = await cli(daemon.dataDir, [
			"skills",
			"list",
			"--allow-renderer",
		]);
		expect(list.code).not.toBe(0);
		expect(list.stderr).toContain("--allow-renderer");
		const result = await run(
			daemon,
			"skills",
			"install",
			folder,
			"--allow-renderer",
		);
		expect(result.renderer_sha256).toBe(
			new Bun.CryptoHasher("sha256").update(source).digest("hex"),
		);
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 60000);

test("a daemon restart refreshes untouched default skills and keeps edited ones", async () => {
	const root = tempDir("fc-skill-refresh.");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root);
		const skills = join(daemon.dataDir, "skills");
		const record = join(daemon.dataDir, ".bundled-skills.json");
		const bundled = BUNDLED_TEMPLATES.frames.map((f) => f.id);
		const frame = "letterbox";
		const other = bundled.find((id) => id !== frame && id !== "canvas") ?? "";
		const path = (id: string) => join(skills, id, `assets/frames/${id}.json`);
		const current = readFileSync(path(frame), "utf8");
		const mine = `${readFileSync(path(other), "utf8").trimEnd()} \n`;
		await daemon.stop();
		// an older app wrote `frame` with other bytes; the person edited `other`
		const old = `${current.trimEnd()}\n\n`;
		writeFileSync(path(frame), old);
		writeFileSync(path(other), mine);
		const hashes = JSON.parse(readFileSync(record, "utf8"));
		hashes[`${frame}/assets/frames/${frame}.json`] = new Bun.CryptoHasher(
			"sha256",
		)
			.update(old)
			.digest("hex");
		writeFileSync(record, JSON.stringify(hashes));
		daemon = await startDaemon(root);
		expect(readFileSync(path(frame), "utf8")).toBe(current);
		expect(readFileSync(path(other), "utf8")).toBe(mine);
		expect((await run(daemon, "skills", "check")).diagnostics).toEqual([]);

		// a default frame the app stopped shipping: the untouched copy stays and is reported, but still checks clean
		await daemon.stop();
		const gone = "---\nname: old-frame\ndescription: Gone\n---\n";
		mkdirSync(join(skills, "old-frame"));
		writeFileSync(join(skills, "old-frame/SKILL.md"), gone);
		const kept = JSON.parse(readFileSync(record, "utf8"));
		kept["old-frame/SKILL.md"] = new Bun.CryptoHasher("sha256")
			.update(gone)
			.digest("hex");
		kept[".frames"] = [...kept[".frames"], "old-frame"];
		writeFileSync(record, JSON.stringify(kept));
		daemon = await startDaemon(root);
		expect(existsSync(join(skills, "old-frame/SKILL.md"))).toBe(true);
		const listed = await run(daemon, "skills", "check");
		expect(listed.diagnostics).toEqual([
			expect.objectContaining({ name: "old-frame", notice: true }),
		]);
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 60000);

test("skill management is readable only on this computer, writable only over the socket", async () => {
	const root = tempDir("fc-manage.");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root);
		const folder = join(root, "notes");
		mkdirSync(folder);
		const content = "---\nname: notes\ndescription: Example\n---\nMy notes";
		writeFileSync(join(folder, "SKILL.md"), content);
		expect((await run(daemon, "skills", "install", folder)).name).toBe("notes");
		const dataDir = daemon.dataDir;
		const shown = await run(daemon, "skills", "show", "notes");
		expect(shown).toMatchObject({
			name: "notes",
			content,
			files: ["SKILL.md"],
			textStyles: [],
		});
		expect(readFileSync(join(shown.folder, "SKILL.md"), "utf8")).toBe(content);
		const http = (
			d: RunningDaemon,
			path: string,
			headers: Record<string, string> = {},
			method = "GET",
		) =>
			fetch(d.url + path, {
				method,
				headers: { authorization: `Bearer ${d.token}`, ...headers },
				...(method === "POST"
					? { body: JSON.stringify({ name: "notes" }) }
					: {}),
			});
		for (const path of [
			"/api/skills",
			"/api/skills/manage",
			"/api/skills/detail?name=notes",
		]) {
			expect((await http(daemon, path)).status).toBe(200);
			expect(
				(await http(daemon, path, { "x-forwarded-for": "127.0.0.1" })).status,
			).toBe(403);
		}
		for (const verb of ["enable", "disable", "remove"])
			expect(
				(await http(daemon, `/api/skills/${verb}`, {}, "POST")).status,
			).toBe(403);
		expect((await run(daemon, "skills", "disable", "notes")).enabled).toBe(
			false,
		);
		await daemon.stop();
		daemon = await startDaemon(root);
		const catalog = async (d: RunningDaemon, path = "/api/skills") => {
			const response = await http(d, path);
			expect(response.status).toBe(200);
			return (await response.json()) as {
				skills: {
					name: string;
					description: string;
					enabled?: boolean;
					bundled?: boolean;
					styles?: string[];
					posters?: Record<string, string>;
				}[];
				diagnostics: unknown[];
			};
		};
		const active = await catalog(daemon);
		expect(active.skills.some((s) => s.name === "notes")).toBeFalse();
		expect((await run(daemon, "skills", "list")).skills).toContainEqual({
			name: "notes",
			description: "Example",
			enabled: false,
		});
		const broken = join(dataDir, "skills/broken");
		mkdirSync(broken);
		expect(await run(daemon, "skills", "directory", "broken")).toEqual({
			ok: true,
			name: "broken",
			path: broken,
		});
		for (const action of ["directory", "show", "disable", "remove", "check"]) {
			const invalid = await cli(daemon.dataDir, [
				"skills",
				action,
				"ⓝotes",
				"--json",
			]);
			expect(invalid.code).not.toBe(0);
			expect(invalid.stdout + invalid.stderr).toContain("valid skill name");
		}
		writeFileSync(join(broken, "SKILL.md"), "Missing frontmatter");
		const managed = await catalog(daemon, "/api/skills/manage");
		expect(managed.skills).toContainEqual({
			name: "notes",
			description: "Example",
			enabled: false,
			bundled: false,
			styles: [],
			posters: {},
		});
		expect(managed.skills).toContainEqual(
			expect.objectContaining({
				name: "letterbox",
				bundled: true,
				enabled: true,
				frame: "letterbox",
			}),
		);
		expect(managed.skills).toContainEqual(
			expect.objectContaining({ name: "broken", description: "" }),
		);
		expect(managed.diagnostics).toContainEqual(
			expect.objectContaining({ name: "broken" }),
		);
		expect((await run(daemon, "skills", "show", "notes")).content).toBe(
			content,
		);
		expect((await run(daemon, "skills", "enable", "notes")).enabled).toBeTrue();
		expect((await catalog(daemon)).skills).toContainEqual({
			name: "notes",
			description: "Example",
		});
		const removed = await run(daemon, "skills", "remove", "notes");
		expect(existsSync(shown.folder)).toBeFalse();
		expect(readFileSync(join(removed.archived_path, "SKILL.md"), "utf8")).toBe(
			content,
		);
		expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toBe(content);
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 30000);

test("skills list reports a deleted default skill and skills restore brings it back", async () => {
	const root = tempDir("fc-skill-restore.");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root);
		const folder = join(daemon.dataDir, "skills/letterbox");
		expect(existsSync(folder)).toBe(true);
		// the person deletes it; the next start does not bring it back and the list says how to
		await daemon.stop();
		rmSync(folder, { recursive: true });
		daemon = await startDaemon(root);
		expect(existsSync(folder)).toBe(false);
		const listed = await run(daemon, "skills", "list");
		expect(listed.skills.map((s: { name: string }) => s.name)).not.toContain(
			"letterbox",
		);
		expect(listed.diagnostics).toEqual([
			expect.objectContaining({
				name: "letterbox",
				notice: true,
				message: expect.stringContaining("skills restore letterbox"),
			}),
		]);
		expect((await run(daemon, "skills", "check")).diagnostics).toHaveLength(1);

		const restored = await run(daemon, "skills", "restore", "letterbox");
		expect(restored.name).toBe("letterbox");
		expect(existsSync(join(folder, "SKILL.md"))).toBe(true);
		const after = await run(daemon, "skills", "list");
		expect(after.diagnostics).toEqual([]);
		expect(after.skills.map((s: { name: string }) => s.name)).toContain(
			"letterbox",
		);

		// a folder of that name, a name that is not a default skill and a missing name are refused
		for (const args of [
			["skills", "restore", "letterbox"],
			["skills", "restore", "notes"],
			["skills", "restore"],
		]) {
			const refused = await cli(daemon.dataDir, [...args, "--json"]);
			expect(refused.code).not.toBe(0);
		}
		const again = await cli(daemon.dataDir, [
			"skills",
			"restore",
			"letterbox",
			"--json",
		]);
		expect(again.stdout + again.stderr).toContain("already exists");
		// restarting keeps the restored copy and reports nothing
		await daemon.stop();
		daemon = await startDaemon(root);
		expect((await run(daemon, "skills", "list")).diagnostics).toEqual([]);
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 60000);

test("deleting or disabling bundled skills removes them from templates list and supports a 0-template daemon (#2491)", async () => {
	const root = tempDir("fc-zero-templates.");
	let daemon: RunningDaemon | undefined;
	try {
		daemon = await startDaemon(root);
		// Create an existing project with letterbox before removing letterbox
		const existing = join(root, "existing-letterbox");
		await run(
			daemon,
			"create",
			existing,
			"--frame",
			"letterbox",
			"--style",
			"dev-demo",
		);

		// Remove letterbox -> gone from templates list and create --frame letterbox fails
		await run(daemon, "skills", "remove", "letterbox");
		const afterRemove = await run(daemon, "templates", "list");
		expect(afterRemove.frames.map((f: { id: string }) => f.id)).not.toContain(
			"letterbox",
		);
		expect(afterRemove.styles.map((s: { id: string }) => s.id)).not.toContain(
			"dev-demo",
		);
		const denied = await cli(daemon.dataDir, [
			"create",
			join(root, "denied-letterbox"),
			"--frame",
			"letterbox",
			"--json",
		]);
		expect(denied.code).not.toBe(0);

		// Persists across daemon restart
		await daemon.stop();
		daemon = await startDaemon(root);
		const afterRestart = await run(daemon, "templates", "list");
		expect(afterRestart.frames.map((f: { id: string }) => f.id)).not.toContain(
			"letterbox",
		);

		// Disable every remaining bundled skill -> 0 frames and 0 styles
		for (const f of BUNDLED_TEMPLATES.frames) {
			if (f.id === "letterbox") continue;
			await run(daemon, "skills", "disable", f.id);
		}
		const emptyJson = await run(daemon, "templates", "list");
		expect(emptyJson.frames).toEqual([]);
		expect(emptyJson.styles).toEqual([]);
		const emptyHuman = await cli(daemon.dataDir, ["templates", "list"]);
		expect(emptyHuman.code).toBe(0);
		expect(emptyHuman.stdout.trim()).toBe("No templates");

		// Creating a blank project without --frame still succeeds in 0-template state
		const blank = join(root, "blank-project");
		await run(daemon, "create", blank, "--name", "Blank");
		const shown = await run(daemon, "--project", blank, "show", "--doc");
		expect(shown.doc.name).toBe("Blank");

		// Existing project created before removal still opens cleanly
		const reopened = await run(daemon, "--project", existing, "show", "--doc");
		expect(reopened.doc.frame).toBe("letterbox");
		expect(reopened.doc.style).toBe("dev-demo");

		// Re-enabling one skill restores its frame and styles
		await run(daemon, "skills", "enable", "post-app");
		const oneBack = await run(daemon, "templates", "list");
		expect(oneBack.frames.map((f: { id: string }) => f.id)).toEqual([
			"post-app",
		]);
		expect(oneBack.styles.map((s: { id: string }) => s.id)).toEqual(["tips"]);
	} finally {
		await daemon?.stop();
		cleanup(root);
	}
}, 60000);
