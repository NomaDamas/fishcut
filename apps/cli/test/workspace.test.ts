import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import {
	createAsset,
	createDocument,
	serializeDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	outputRoot,
	projectOutputFolder,
} from "@fishcut/core/protocol/output-folder";
import { physicalPath } from "@fishcut/core/protocol/project-folder";
import { PublishingStore, ScheduleStore } from "@fishcut/core/publishing";
import { WorkspaceLock } from "@fishcut/core/workspace-lock";
import {
	adoptProjects,
	runWorkspace,
	workspacePaths,
} from "../src/workspace.ts";
import { cli, type RunningDaemon, startDaemon } from "./helpers.ts";

const document = () => serializeDocument(createDocument({ name: "demo" }));
const temp = () => mkdtempSync(join("/tmp", "fishcut-cli-workspace-test."));

function imageDocument(...paths: string[]) {
	return {
		...createDocument({ name: "image project" }),
		assets: paths.map((path) =>
			createAsset(createDefaultKinds(), {
				kind: "image",
				props: { width: 1, height: 1 },
				source: {
					root: "project",
					path,
					sha256: new Bun.CryptoHasher("sha256")
						.update("image bytes")
						.digest("hex"),
				},
			}),
		),
	};
}

describe("workspace adoption", () => {
	test("dry run preserves the old project and apply moves state while keeping results", async () => {
		const root = temp();
		try {
			const from = join(root, "Movies", "Fishcut");
			const project = join(from, "demo");
			const to = join(root, ".fishcut", "projects");
			mkdirSync(join(project, "media", "imported"), { recursive: true });
			mkdirSync(join(project, "exports"), { recursive: true });
			writeFileSync(
				join(project, "document.json"),
				serializeDocument({
					...createDocument({ name: "demo" }),
					assets: [
						createAsset(createDefaultKinds(), {
							kind: "video",
							source: {
								root: "project",
								path: "input.mov",
								sha256: new Bun.CryptoHasher("sha256")
									.update("original")
									.digest("hex"),
							},
							props: { duration_us: 1000000, width: 640, height: 480 },
						}),
					],
				}),
			);
			writeFileSync(join(project, "input.mov"), "original");
			writeFileSync(join(project, "flat.mp4"), "another finished result");
			writeFileSync(join(project, "exports", "demo.cover.jpg"), "cover");
			mkdirSync(join(project, "publish"));
			writeFileSync(join(project, "publish", "ready.mp4"), "ready");
			writeFileSync(join(project, "media", "imported", "clip.mp4"), "clip");
			writeFileSync(join(project, "exports", "demo.mp4"), "render");

			const originalInputInode = statSync(join(project, "input.mov")).ino;
			const env = { HOME: root };
			const workspace = dirname(to);
			const outputs = projectOutputFolder(join(to, "demo"), "renders", env);
			expect(await adoptProjects(from, to, false, workspace, env)).toEqual([
				expect.objectContaining({ name: "demo", status: "ready", outputs }),
			]);
			expect(existsSync(join(project, "document.json"))).toBe(true);
			expect(existsSync(join(to, "demo"))).toBe(false);

			expect(
				(await adoptProjects(from, to, true, workspace, env))[0],
			).toMatchObject({
				status: "moved",
				outputs,
			});
			expect(existsSync(join(to, "demo", "document.json"))).toBe(true);
			expect(
				existsSync(join(to, "demo", "media", "imported", "clip.mp4")),
			).toBe(true);
			const shared = join(
				root,
				".fishcut",
				"assets",
				"objects",
				new Bun.CryptoHasher("sha256").update("clip").digest("hex"),
			);
			expect(existsSync(shared)).toBe(process.platform === "darwin");
			expect(
				readFileSync(join(from, "demo", "renders", "demo.mp4"), "utf8"),
			).toBe("render");
			expect(existsSync(join(from, "demo", "exports"))).toBe(false);
			expect(
				readFileSync(join(from, "demo", "covers", "demo.cover.jpg"), "utf8"),
			).toBe("cover");
			expect(
				readFileSync(join(from, "demo", "publish", "ready.mp4"), "utf8"),
			).toBe("ready");
			expect(
				readFileSync(join(from, "demo", "renders", "flat.mp4"), "utf8"),
			).toBe("another finished result");
			expect(readFileSync(join(to, "demo", "input.mov"), "utf8")).toBe(
				"original",
			);
			const digest = new Bun.CryptoHasher("sha256")
				.update("original")
				.digest("hex");
			expect(statSync(join(to, "demo", "input.mov")).ino).toBe(
				process.platform === "darwin"
					? statSync(join(workspace, "assets", "objects", digest)).ino
					: originalInputInode,
			);
			expect(existsSync(join(from, "demo", "renders", "input.mov"))).toBe(
				false,
			);
			expect(statSync(join(from, "demo", "renders", "demo.mp4")).ino).toBe(
				statSync(join(to, "demo", "exports", "demo.mp4")).ino,
			);
			expect(await adoptProjects(from, to, true, workspace, env)).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	// d59166ed0, ebf827b26, 1132cb1bc: adoption keeps every generated result under its output root and preserves source media.
	test("moving a workspace preserves each combination of renders, covers and handoffs", async () => {
		const outputs = [
			["exports/video.mp4", "renders/video.mp4"],
			["exports/clip.cover.jpg", "covers/clip.cover.jpg"],
			["publish/ready.mp4", "publish/ready.mp4"],
		] as const;
		for (let mask = 0; mask < 1 << outputs.length; mask++) {
			const root = temp();
			try {
				const env = { HOME: root };
				const from = outputRoot(env);
				const source = join(from, "demo");
				const projects = join(root, ".fishcut", "projects");
				mkdirSync(join(source, "media"), { recursive: true });
				writeFileSync(
					join(source, "document.json"),
					serializeDocument(imageDocument("media/input.jpg")),
				);
				writeFileSync(join(source, "media/input.jpg"), "image bytes");
				const chosen = outputs.filter((_, i) => mask & (1 << i));
				for (const [oldPath] of chosen) {
					const file = join(source, oldPath);
					mkdirSync(dirname(file), { recursive: true });
					writeFileSync(file, `artifact ${oldPath}`);
				}
				const apply = () =>
					adoptProjects(from, projects, true, dirname(projects), env);
				expect((await apply())[0]?.status, `mask ${mask}`).toBe("moved");
				expect(await apply()).toEqual([]);
				expect(
					readFileSync(join(projects, "demo/media/input.jpg"), "utf8"),
				).toBe("image bytes");
				for (const [oldPath, newPath] of chosen)
					expect(readFileSync(join(source, newPath), "utf8")).toBe(
						`artifact ${oldPath}`,
					);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		}
	});
	// d1f7f582c (#1656): a pending schedule reserves exactly its own project during a workspace move.
	test("adoption leaves every scheduled project in place while moving its unscheduled neighbors", async () => {
		const names = ["one", "two", "three"];
		for (let mask = 0; mask < 1 << names.length; mask++) {
			const root = temp();
			try {
				const source = join(root, "old"),
					workspace = join(root, "workspace"),
					destination = join(workspace, "projects");
				const schedules = join(workspace, "publishing", "schedules");
				mkdirSync(schedules, { recursive: true });
				for (const [i, name] of names.entries()) {
					const project = join(source, name);
					mkdirSync(project, { recursive: true });
					writeFileSync(
						join(project, "document.json"),
						serializeDocument(createDocument({ name })),
					);
					if (mask & (1 << i))
						writeFileSync(
							join(schedules, `${name}.json`),
							JSON.stringify({
								id: name,
								at: "2030-01-01",
								project: realpathSync(project),
								status: i % 2 ? "firing" : "scheduled",
							}),
						);
				}
				const moved = await adoptProjects(
					source,
					destination,
					true,
					workspace,
					{ HOME: root },
				);
				expect(moved).toHaveLength(names.length);
				for (const [i, name] of names.entries()) {
					const reserved = Boolean(mask & (1 << i));
					expect(existsSync(join(source, name, "document.json"))).toBe(
						reserved,
					);
					expect(existsSync(join(destination, name, "document.json"))).toBe(
						!reserved,
					);
				}
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		}
	});

	test("adoption skips unrelated documents, projects with active schedules, and linked export folders", async () => {
		const root = temp();
		try {
			const source = join(root, "old"),
				destination = join(root, "workspace", "projects");
			for (const name of ["unrelated", "scheduled", "linked"]) {
				const project = join(source, name);
				mkdirSync(project, { recursive: true });
				writeFileSync(
					join(project, "document.json"),
					name === "unrelated"
						? "{}"
						: serializeDocument(createDocument({ name })),
				);
			}
			symlinkSync(root, join(source, "linked", "exports"));
			const schedules = join(root, "workspace", "publishing", "schedules");
			mkdirSync(schedules, { recursive: true });
			writeFileSync(
				join(schedules, "entry.json"),
				JSON.stringify({
					id: "one",
					at: "2030-01-01",
					project: realpathSync(join(source, "scheduled")),
					status: "scheduled",
				}),
			);
			for (const apply of [false, true]) {
				expect(
					(await adoptProjects(source, destination, apply)).map(
						(p) => p.reason,
					),
				).toEqual([
					"exports is not a directory",
					"active publish schedule",
					"invalid Fishcut document",
				]);
			}
			expect(existsSync(join(destination, "linked"))).toBe(false);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("adoption preserves linked files and the daemon serves only media within this project's allowed roots", async () => {
		const root = temp();
		let daemon: RunningDaemon | undefined;
		try {
			const workspace = join(root, "data"),
				projects = join(workspace, "projects"),
				from = join(root, "old");
			const blocked = join(from, "blocked"),
				stable = join(from, "stable");
			for (const dir of [
				join(from, "shared"),
				join(projects, "shared"),
				join(stable, "images", "clips"),
				blocked,
			]) {
				mkdirSync(dir, { recursive: true });
			}
			writeFileSync(join(from, "shared", "clip.png"), "image bytes");
			writeFileSync(join(projects, "shared", "clip.png"), "different image");
			// Both choices exist after a move, but the link would silently refer to a different file.
			symlinkSync("../shared", join(blocked, "linked-dir"));
			symlinkSync("linked-dir", join(blocked, "media"));
			const original = imageDocument("media/clip.png");
			writeFileSync(
				join(blocked, "document.json"),
				serializeDocument(original),
			);

			// Internal directory and file links may include multiple hops and "..". The cache file stays external.
			symlinkSync("images", join(stable, "media"));
			symlinkSync("clips", join(stable, "images", "imported"));
			symlinkSync(
				"../original.png",
				join(stable, "images", "clips", "linked.png"),
			);
			writeFileSync(join(stable, "images", "original.png"), "image bytes");
			const cached = join(root, "cache.png");
			writeFileSync(cached, "image bytes");
			symlinkSync(cached, join(stable, "cache.png"));
			const moved = imageDocument("media/imported/linked.png", "cache.png");
			writeFileSync(join(stable, "document.json"), serializeDocument(moved));
			const target = join(projects, "stable");
			for (const apply of [false, true]) {
				const rows = await adoptProjects(from, projects, apply, workspace, {
					HOME: root,
				});
				expect(rows).toMatchObject([
					{
						name: "blocked",
						status: "skipped",
						reason: expect.stringContaining(
							"asset media/clip.png depends on its current project location (linked-dir -> ../shared)",
						),
					},
					{ name: "stable", status: apply ? "moved" : "ready" },
				]);
				expect(existsSync(join(projects, "blocked"))).toBe(false);
				expect(existsSync(join(blocked, "document.json"))).toBe(true);
				expect(existsSync(target)).toBe(apply);
			}
			expect(realpathSync(join(target, "cache.png"))).toBe(
				realpathSync(cached),
			);
			expect(readFileSync(join(blocked, "media", "clip.png"), "utf8")).toBe(
				"image bytes",
			);
			expect(readFileSync(join(target, "cache.png"), "utf8")).toBe(
				"image bytes",
			);
			expect(
				realpathSync(join(target, "media", "imported", "linked.png")),
			).toBe(realpathSync(join(target, "images", "original.png")));
			daemon = await startDaemon(
				root,
				{ HOME: root, FISHCUT_PROJECTS_DIR: projects },
				workspace,
			);
			for (const path of [blocked, target]) {
				const edit = await cli(workspace, [
					"--project",
					path,
					"apply",
					JSON.stringify({
						type: "document.set_name",
						params: { name: "edited" },
					}),
					"--no-start",
					"--json",
				]);
				expect(edit.code, edit.stderr || edit.stdout).toBe(0);
				expect(
					JSON.parse(readFileSync(join(path, "document.json"), "utf8")).name,
				).toBe("edited");
			}
			for (const [doc, locator, status] of [
				[original, "media/clip.png", 404], // Relative link to a sibling of the original project.
				[moved, "media/imported/linked.png", 200], // Internal link chain in the adopted project.
				[moved, "cache.png", 404], // Absolute link outside the project and CapCut cache roots.
			] as const) {
				const asset = doc.assets.find((a) => a.source?.path === locator);
				if (!asset) throw new Error(`missing fixture asset: ${locator}`);
				const response = await fetch(
					`${daemon.url}/api/projects/${doc.id}/media/${asset.id}`,
					{ headers: { authorization: `Bearer ${daemon.token}` } },
				);
				expect(response.status, locator).toBe(status);
				if (status === 200) {
					expect(await response.text()).toBe("image bytes");
				} else {
					expect(await response.json()).toMatchObject({
						error: { code: "media_unavailable" },
					});
				}
			}
		} finally {
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("adoption skips a direct external relative link and an absolute link through the old project", async () => {
		const root = temp();
		try {
			const workspace = join(root, "data"),
				projects = join(workspace, "projects"),
				from = join(root, "old");
			const source = join(from, "demo"),
				link = join(source, "asset.png");
			mkdirSync(source, { recursive: true });
			writeFileSync(
				join(source, "document.json"),
				serializeDocument(imageDocument("asset.png")),
			);
			writeFileSync(join(from, "external.png"), "image bytes");
			for (const target of ["../external.png", join(root, "cache-link")]) {
				if (target.startsWith("/")) {
					symlinkSync(join(source, "local.png"), target);
					writeFileSync(join(source, "local.png"), "image bytes");
				}
				symlinkSync(target, link);
				for (const apply of [false, true]) {
					const [row] = await adoptProjects(from, projects, apply, workspace, {
						HOME: root,
					});
					expect(row).toMatchObject({
						status: "skipped",
						reason: expect.stringContaining(
							"asset asset.png depends on its current project location",
						),
					});
					expect(existsSync(join(projects, "demo"))).toBe(false);
					expect(readFileSync(link, "utf8")).toBe("image bytes");
				}
				rmSync(link);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("a project keeps its original assets when a sibling project supplies them", async () => {
		const home = temp();
		try {
			const workspace = join(home, "data"),
				projects = join(workspace, "projects"),
				from = join(home, "old");
			// The supplying project sorts first. Moving any project before checking its siblings would break this link.
			const library = join(from, "a-library"),
				clip = join(from, "z-clip");
			mkdirSync(library, { recursive: true });
			mkdirSync(clip);
			writeFileSync(join(library, "document.json"), document());
			writeFileSync(
				join(clip, "document.json"),
				serializeDocument(imageDocument("image.png")),
			);
			const cached = join(home, "cache.png");
			writeFileSync(cached, "image bytes");
			symlinkSync(cached, join(library, "cache.png"));
			symlinkSync("../a-library/cache.png", join(clip, "image.png"));
			for (const apply of [false, true]) {
				const rows = await adoptProjects(from, projects, apply, workspace, {
					HOME: home,
				});
				expect(rows).toMatchObject([
					{
						name: "a-library",
						status: "skipped",
						reason: expect.stringContaining(
							"asset z-clip/image.png uses this project",
						),
					},
					{
						name: "z-clip",
						status: "skipped",
						reason: expect.stringContaining(
							"asset image.png depends on its current project location",
						),
					},
				]);
				expect(readFileSync(join(clip, "image.png"), "utf8")).toBe(
					"image bytes",
				);
				expect(existsSync(join(library, "document.json"))).toBe(true);
				expect(existsSync(projects)).toBe(false);
			}
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("an interrupted handoff retains its journal if a copied asset now depends on the old location", async () => {
		const root = temp();
		try {
			const workspace = join(root, ".fishcut"),
				projects = join(workspace, "projects"),
				from = join(root, "old");
			const source = join(from, "demo"),
				target = join(projects, "demo");
			const env = { HOME: root };
			mkdirSync(join(source, "publish"), { recursive: true });
			writeFileSync(
				join(source, "document.json"),
				serializeDocument(imageDocument("link.png")),
			);
			writeFileSync(join(source, "original.png"), "image bytes");
			symlinkSync("original.png", join(source, "link.png"));
			writeFileSync(join(source, "publish", "handoff.mp4"), "handoff");
			const publish = projectOutputFolder(target, "publish", env);
			mkdirSync(dirname(publish), { recursive: true });
			writeFileSync(publish, "blocked publish directory");
			await expect(
				adoptProjects(from, projects, true, workspace, env),
			).rejects.toThrow("result directory");

			// Recreate an interrupted cross-volume handoff with an intact original in the journal-owned backup.
			const journalRoot = join(workspace, ".adoptions");
			const journal = join(journalRoot, readdirSync(journalRoot)[0] as string);
			const record = join(
				journal,
				readdirSync(journal).find((name) => name.endsWith(".json")) as string,
			);
			const plan = JSON.parse(readFileSync(record, "utf8"));
			const backup = join(from, `.adopt-${plan.token}`);
			cpSync(target, backup, { recursive: true, verbatimSymlinks: true });
			const id = statSync(backup, { bigint: true });
			writeFileSync(
				record,
				JSON.stringify({ ...plan, source: `${id.dev}:${id.ino}` }),
			);
			writeFileSync(join(from, "external.png"), "image bytes");
			for (const dir of [target, backup]) {
				rmSync(join(dir, "link.png"));
				symlinkSync("../external.png", join(dir, "link.png"));
			}
			rmSync(publish);
			for (const apply of [false, true]) {
				const [row] = await adoptProjects(
					from,
					projects,
					apply,
					workspace,
					env,
				);
				expect(row).toMatchObject({
					status: "skipped",
					reason: expect.stringContaining(
						"asset link.png depends on its current project location",
					),
				});
				expect(readFileSync(join(backup, "link.png"), "utf8")).toBe(
					"image bytes",
				);
				expect(existsSync(join(target, "document.json"))).toBe(true);
				expect(existsSync(record)).toBe(true);
				expect(existsSync(publish)).toBe(false);
			}
			// A prepared cross-volume copy can also be inside the journal's container, just before its final rename.
			// Only that copy now has the unsafe link; checking the original backup alone would miss it.
			rmSync(join(backup, "link.png"));
			symlinkSync("original.png", join(backup, "link.png"));
			const container = join(projects, `.adopt-${plan.token}`);
			mkdirSync(container);
			const tree = join(container, "project");
			renameSync(target, tree);
			const stageId = statSync(container, { bigint: true });
			writeFileSync(
				record,
				JSON.stringify({
					...plan,
					source: `${id.dev}:${id.ino}`,
					container: `${stageId.dev}:${stageId.ino}`,
				}),
			);
			for (const apply of [false, true]) {
				const [row] = await adoptProjects(
					from,
					projects,
					apply,
					workspace,
					env,
				);
				expect(row?.status).toBe("skipped");
				expect(existsSync(join(tree, "document.json"))).toBe(true);
				expect(existsSync(target)).toBe(false);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test.skipIf(process.platform !== "darwin")(
		"a copied project retains Finder tags, binary metadata and resource forks, and a damaged copy keeps the original",
		async () => {
			const home = temp();
			try {
				const workspace = join(home, ".fishcut"),
					projects = join(workspace, "projects"),
					from = join(home, "incoming");
				const original = join(from, "demo"),
					target = join(projects, "demo"),
					env = { HOME: home };
				const media = join("media", "imported"),
					asset = join(media, "clip.mov"),
					plain = join(media, "plain.mov");
				const fork = join(asset, "..namedfork", "rsrc");
				const binary = Buffer.alloc(1024 * 1024 + 5, 0x41);
				binary.write("end", binary.length - 3);
				const xattr = (...args: string[]) => {
					const proc = Bun.spawnSync(["/usr/bin/xattr", ...args]);
					expect(proc.exitCode, proc.stderr.toString()).toBe(0);
					return proc.stdout.toString().replace(/\s/g, "").toLowerCase();
				};
				const tag = "com.apple.metadata:_kMDItemUserTags";
				const tags = Buffer.from(
					'<plist version="1.0"><array><string>Fishcut</string></array></plist>',
				).toString("hex");
				mkdirSync(join(original, media), { recursive: true });
				mkdirSync(join(original, "publish"));
				writeFileSync(join(original, "document.json"), document());
				writeFileSync(join(original, asset), "video");
				writeFileSync(join(original, plain), "video");
				writeFileSync(join(original, fork), binary);
				const reader = `user:${userInfo().username} allow readattr`;
				execFileSync("/bin/chmod", ["+a", reader, join(original, asset)]);
				execFileSync("/usr/bin/chflags", ["hidden", join(original, asset)]);
				// 9e0a3bfff: preserving the file bytes alone is insufficient for every named extended attribute.
				const attributes = [1, 2, 15, 64].map((length) => ({
					name: `com.fishcut.test.bytes-${length}`,
					hex: Buffer.from(
						Array.from({ length }, (_, i) => (length + i * 237) % 256),
					).toString("hex"),
				}));
				for (const { name, hex } of attributes)
					xattr("-wsx", "--", name, hex, join(original, media));

				writeFileSync(join(original, "publish", "upload.mp4"), "handoff");
				symlinkSync(asset, join(original, "shortcut"));
				// The text output of xattr -px is larger than the default child-process buffer for this binary attribute.
				const large = Buffer.alloc(600_000, 0x9b),
					largeName = "com.fishcut.test.large";
				const { dlopen } = await import("bun:ffi");
				const native = dlopen("/usr/lib/libSystem.B.dylib", {
					setxattr: {
						args: ["cstring", "cstring", "ptr", "usize", "u32", "i32"],
						returns: "i32",
					},
				});
				try {
					expect(
						native.symbols.setxattr(
							Buffer.from(`${original}\0`),
							Buffer.from(`${largeName}\0`),
							large,
							large.length,
							0,
							1,
						),
					).toBe(0);
				} finally {
					native.close();
				}

				// A preexisting CAS object must not transfer its own private attributes to an untagged project asset.
				const objects = join(workspace, "assets", "objects");
				mkdirSync(objects, { recursive: true });
				const object = join(
					objects,
					new Bun.CryptoHasher("sha256").update("video").digest("hex"),
				);
				writeFileSync(object, "video");
				xattr("-wsx", "--", tag, tags, object);
				xattr("-wsx", "--", tag, tags, original);
				xattr("-wsx", "--", tag, tags, join(original, asset));
				xattr(
					"-wsx",
					"--",
					"com.fishcut.test.binary",
					"00ff42",
					join(original, media),
				);
				xattr(
					"-wsx",
					"--",
					"com.fishcut.test.link",
					"01fe",
					join(original, "shortcut"),
				);

				// Resume from the same durable pre-copy record the CLI writes when the source and target volumes differ.
				const token = crypto.randomUUID(),
					stage = join(projects, `.adopt-${token}`),
					backup = join(from, `.adopt-${token}`);
				mkdirSync(stage, { recursive: true });
				const hash = (text: string) =>
					new Bun.CryptoHasher("sha256").update(text).digest("hex");
				const journal = join(
					workspace,
					".adoptions",
					hash(
						JSON.stringify([
							physicalPath(from),
							physicalPath(projects),
							physicalPath(outputRoot(env)),
						]),
					),
				);
				mkdirSync(journal, { recursive: true });
				const inode = (path: string) => {
					const info = statSync(path, { bigint: true });
					return `${info.dev}:${info.ino}`;
				};
				const record = join(journal, `${hash("demo")}.json`);
				writeFileSync(
					record,
					JSON.stringify({
						name: "demo",
						source: inode(original),
						target: inode(stage),
						token,
						preparing: true,
					}),
				);
				const publish = projectOutputFolder(target, "publish", env);
				mkdirSync(dirname(publish), { recursive: true });
				writeFileSync(publish, "blocking output");
				await expect(
					adoptProjects(from, projects, true, workspace, env),
				).rejects.toThrow("result directory");
				expect(
					execFileSync("/usr/bin/xattr", ["-spx", largeName, target], {
						maxBuffer: 4 * 1024 * 1024,
					})
						.toString()
						.replace(/\s/g, "")
						.toLowerCase(),
				).toBe(large.toString("hex"));
				expect(inode(join(target, plain))).not.toBe(inode(object));
				expect(xattr("-psx", "--", tag, target)).toBe(tags);
				expect(xattr("-psx", "--", tag, join(target, asset))).toBe(tags);
				expect(
					xattr("-psx", "--", "com.fishcut.test.binary", join(target, media)),
				).toBe("00ff42");
				expect(
					xattr(
						"-psx",
						"--",
						"com.fishcut.test.link",
						join(target, "shortcut"),
					),
				).toBe("01fe");
				expect(readFileSync(join(target, fork)).equals(binary)).toBe(true);
				expect(inode(join(target, plain))).not.toBe(inode(join(target, asset)));

				for (const { name, hex } of attributes) {
					expect(xattr("-psx", "--", name, join(target, media))).toBe(hex);
				}
				rmSync(publish);
				// 9e0a3bfff: a resumed native copy must retain the backup for *every* subset of lost ACL, BSD flag and link metadata.
				for (let mask = 1; mask < 8; mask++) {
					const moved = join(target, asset);
					const retained = join(backup, asset);
					if (mask & 1) execFileSync("/bin/chmod", ["-a", reader, moved]);
					if (mask & 2) execFileSync("/usr/bin/chflags", ["nohidden", moved]);
					if (mask & 4)
						xattr(
							"-wsx",
							"--",
							"com.fishcut.test.link",
							"eeee",
							join(target, "shortcut"),
						);
					await expect(
						adoptProjects(from, projects, true, workspace, env),
					).rejects.toThrow("original retained");
					expect(
						execFileSync("/bin/ls", ["-led", retained], { encoding: "utf8" }),
					).toContain("allow readattr");
					expect(
						execFileSync("/usr/bin/stat", ["-f", "%Sf", retained], {
							encoding: "utf8",
						}).trim(),
					).toContain("hidden");
					expect(
						xattr(
							"-psx",
							"--",
							"com.fishcut.test.link",
							join(backup, "shortcut"),
						),
					).toBe("01fe");
					if (mask & 1) execFileSync("/bin/chmod", ["+a", reader, moved]);
					if (mask & 2) execFileSync("/usr/bin/chflags", ["hidden", moved]);
					if (mask & 4)
						xattr(
							"-wsx",
							"--",
							"com.fishcut.test.link",
							"01fe",
							join(target, "shortcut"),
						);
				}
				writeFileSync(join(target, fork), Buffer.alloc(binary.length, 0x42));
				await expect(
					adoptProjects(from, projects, true, workspace, env),
				).rejects.toThrow("com.apple.ResourceFork differs");
				expect(readFileSync(join(backup, fork)).equals(binary)).toBe(true);
				expect(existsSync(record)).toBe(true);
				writeFileSync(join(target, fork), binary);
				xattr("-ds", "--", tag, target);
				await expect(
					adoptProjects(from, projects, true, workspace, env),
				).rejects.toThrow(tag);
				expect(xattr("-psx", "--", tag, backup)).toBe(tags);
				xattr("-wsx", "--", tag, tags, target);
				expect(
					(await adoptProjects(from, projects, true, workspace, env))[0]
						?.status,
				).toBe("moved");
				expect(readFileSync(join(target, fork)).equals(binary)).toBe(true);
				expect(existsSync(backup)).toBe(false);
				expect(existsSync(record)).toBe(false);
			} finally {
				rmSync(home, { recursive: true, force: true });
			}
		},
	);

	test.skipIf(process.platform !== "darwin")(
		"failed adoption returns the project and its in-project render together",
		async () => {
			const home = temp();
			try {
				const source = join(home, "old"),
					project = join(source, "demo"),
					workspace = join(home, "isolated");
				const clip = join(project, "media", "imported", "clip.mp4");
				const objects = join(workspace, "assets", "objects");
				mkdirSync(dirname(clip), { recursive: true });
				mkdirSync(join(project, "exports"));
				mkdirSync(objects, { recursive: true });
				writeFileSync(clip, "clip");
				writeFileSync(
					join(
						objects,
						new Bun.CryptoHasher("sha256").update("clip").digest("hex"),
					),
					"wrong bytes",
				);
				writeFileSync(join(project, "exports", "demo.mp4"), "render");
				writeFileSync(
					join(project, "document.json"),
					serializeDocument(createDocument({ name: "demo" })),
				);
				await expect(
					adoptProjects(source, join(workspace, "projects"), true, workspace, {
						HOME: home,
						FISHCUT_EXIT_WITH_PID: String(process.pid),
					}),
				).rejects.toThrow("workspace asset object is invalid");
				expect(existsSync(join(workspace, "projects", "demo"))).toBe(false);
				expect(existsSync(join(project, "document.json"))).toBe(true);
				expect(readFileSync(join(project, "exports", "demo.mp4"), "utf8")).toBe(
					"render",
				);
			} finally {
				rmSync(home, { recursive: true, force: true });
			}
		},
	);

	for (const mode of ["normal", "automated", "explicit output"] as const) {
		test(`a custom workspace reports and preserves its ${mode} result folder`, async () => {
			const home = temp();
			try {
				const workspace = join(home, "custom");
				const projects = join(workspace, "projects");
				const target = join(projects, "demo");
				const from = join(home, "incoming");
				const source = join(from, "demo");
				const oldExports = join(source, "exports");
				mkdirSync(join(oldExports, "renders", "renders"), { recursive: true });
				mkdirSync(join(oldExports, "bundle", "parts"), { recursive: true });
				writeFileSync(join(source, "document.json"), document());
				writeFileSync(join(oldExports, "demo.mp4"), "render");
				writeFileSync(
					join(oldExports, "renders", "renders", "keep.txt"),
					"nested render",
				);
				writeFileSync(
					join(oldExports, "bundle", "parts", "keep.txt"),
					"nested bundle",
				);
				const env: NodeJS.ProcessEnv = {
					HOME: home,
					FISHCUT_DATA_DIR: workspace,
				};
				if (mode !== "normal") env.FISHCUT_EXIT_WITH_PID = String(process.pid);
				if (mode === "explicit output")
					env.FISHCUT_OUTPUT_DIR = join(home, "outputs");
				const outputs = projectOutputFolder(target, "renders", env);
				expect(
					(await adoptProjects(from, projects, false, workspace, env))[0],
				).toMatchObject({
					status: "ready",
					outputs,
				});
				expect(existsSync(outputs)).toBe(false);
				expect(
					(await adoptProjects(from, projects, true, workspace, env))[0],
				).toMatchObject({
					status: "moved",
					outputs,
				});
				expect(readFileSync(join(outputs, "demo.mp4"), "utf8")).toBe("render");
				expect(
					readFileSync(join(outputs, "bundle", "parts", "keep.txt"), "utf8"),
				).toBe("nested bundle");
				expect(
					readFileSync(
						join(target, "exports", "renders", "renders", "keep.txt"),
						"utf8",
					),
				).toBe("nested render");
				if (mode === "automated") {
					expect(outputs).toBe(physicalPath(join(target, "exports")));
					expect(readdirSync(join(outputs, "renders"))).toEqual(["renders"]);
					expect(existsSync(join(home, "Movies"))).toBe(false);
				} else {
					const root =
						env.FISHCUT_OUTPUT_DIR || join(home, "Movies", "Fishcut");
					expect(dirname(dirname(outputs))).toBe(root);
					expect(
						readFileSync(join(outputs, "renders", "keep.txt"), "utf8"),
					).toBe("nested render");
				}
			} finally {
				rmSync(home, { recursive: true, force: true });
			}
		});
	}

	// ebf827b26: occupancy of the project directory and of each result file are independent.
	test("adoption resolves occupied output names without changing source assets or preexisting projects", async () => {
		for (const location of ["incoming", "nested/drop"]) {
			for (const output of ["absent", "identical", "different"] as const) {
				for (const occupied of [false, true]) {
					const home = temp();
					try {
						const workspace = join(home, ".fishcut");
						const projects = join(workspace, "projects");
						const from = join(home, location);
						const project = join(from, "short");
						const target = join(projects, "short");
						const env = {
							HOME: home,
							FISHCUT_OUTPUT_DIR: join(home, "results"),
						};
						const renders = projectOutputFolder(target, "renders", env);
						mkdirSync(project, { recursive: true });
						mkdirSync(renders, { recursive: true });
						const source = "input.mov";
						const raw = "source footage";
						const base = createDocument({ name: "short" });
						const asset = createAsset(createDefaultKinds(), {
							kind: "video",
							props: { duration_us: 1_000_000, width: 320, height: 180 },
							source: {
								root: "project",
								path: source,
								sha256: new Bun.CryptoHasher("sha256")
									.update(raw)
									.digest("hex"),
							},
						});
						writeFileSync(
							join(project, "document.json"),
							serializeDocument({ ...base, assets: [asset] }),
						);
						writeFileSync(join(project, source), raw);
						writeFileSync(join(project, "final.mp4"), "edit1");
						if (output !== "absent")
							writeFileSync(
								join(renders, "final.mp4"),
								output === "different" ? "edit2" : "edit1",
							);
						if (occupied) {
							mkdirSync(target, { recursive: true });
							writeFileSync(join(target, "document.json"), "already here");
						}
						for (const apply of [false, true]) {
							const [row] = await adoptProjects(
								from,
								projects,
								apply,
								workspace,
								env,
							);
							expect(row?.status).toBe(
								occupied ? "skipped" : apply ? "moved" : "ready",
							);
						}
						if (occupied)
							expect(readFileSync(join(target, "document.json"), "utf8")).toBe(
								"already here",
							);
						const kept = occupied ? project : target;
						expect(readFileSync(join(kept, source), "utf8")).toBe(raw);
						expect(readFileSync(join(kept, "final.mp4"), "utf8")).toBe("edit1");
						const existing = output !== "absent" || !occupied;
						expect(existsSync(join(renders, "final.mp4"))).toBe(existing);
						if (existing)
							expect(readFileSync(join(renders, "final.mp4"), "utf8")).toBe(
								output === "different" ? "edit2" : "edit1",
							);
						const renamed = join(renders, "final-2.mp4");
						expect(existsSync(renamed)).toBe(
							!occupied && output === "different",
						);
						if (existsSync(renamed))
							expect(readFileSync(renamed, "utf8")).toBe("edit1");
						expect(existsSync(join(renders, source))).toBe(false);
					} finally {
						rmSync(home, { recursive: true, force: true });
					}
				}
			}
		}
	});

	test("an existing destination is never overwritten", async () => {
		const root = temp();
		try {
			const from = join(root, "old");
			const project = join(from, "demo");
			const to = join(root, "projects", "demo");
			mkdirSync(project, { recursive: true });
			mkdirSync(to, { recursive: true });
			writeFileSync(join(project, "document.json"), document());
			writeFileSync(join(to, "document.json"), "new\n");
			const [result] = await adoptProjects(from, join(root, "projects"), true);
			expect(result?.status).toBe("skipped");
			expect(readFileSync(join(to, "document.json"), "utf8")).toBe("new\n");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("apply refuses an active workspace daemon lock", async () => {
		const root = temp();
		const previousHome = process.env.HOME;
		const lock = new WorkspaceLock(join(root, ".fishcut"));
		try {
			process.env.HOME = root;
			const workspace = join(root, ".fishcut");
			mkdirSync(workspace, { recursive: true });
			lock.acquire();
			await expect(
				runWorkspace(
					["adopt"],
					{ apply: true },
					{ out: () => {} },
					(input) => input,
				),
			).rejects.toThrow("locked by daemon");
		} finally {
			lock.release();
			if (previousHome === undefined) delete process.env.HOME;
			else process.env.HOME = previousHome;
			rmSync(root, { recursive: true, force: true });
		}
	});
	test("the data-dir flag and environment select the same workspace as the daemon", async () => {
		const root = temp();
		try {
			const fromEnv = join(root, "from-env");
			const fromFlag = join(root, "from-flag");
			expect(workspacePaths({ HOME: root, FISHCUT_DATA_DIR: fromEnv })).toEqual(
				{
					workspace: fromEnv,
					projects: join(fromEnv, "projects"),
					assets: join(fromEnv, "assets", "objects"),
					outputs: join(root, "Movies", "Fishcut"),
				},
			);
			expect(
				workspacePaths(
					{ HOME: root, FISHCUT_DATA_DIR: fromEnv },
					root,
					fromFlag,
				).projects,
			).toBe(join(fromFlag, "projects"));
			mkdirSync(fromFlag);
			const legacy = join(fromFlag, "daemon.lock");
			writeFileSync(legacy, String(process.pid));
			await expect(
				runWorkspace(
					["adopt"],
					{ apply: true, "data-dir": fromFlag },
					{ out: () => {} },
					(p) => p,
				),
			).rejects.toThrow("locked by daemon");
			expect(readFileSync(legacy, "utf8")).toBe(String(process.pid));
			const guard = new WorkspaceLock(fromFlag);
			guard.acquire();
			guard.release();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("an open source project retains its lock even when its workspace is stopped", async () => {
		const root = temp();
		try {
			const source = join(root, "old", "p");
			mkdirSync(join(source, ".fishcut"), { recursive: true });
			writeFileSync(join(source, "document.json"), document());
			const active = join(source, ".fishcut", "daemon.lock");
			writeFileSync(active, String(process.pid));
			expect(
				(
					await adoptProjects(
						join(root, "old"),
						join(root, "workspace", "projects"),
						true,
					)
				)[0],
			).toMatchObject({ status: "skipped", reason: "project lock present" });
			expect(readFileSync(active, "utf8")).toBe(String(process.pid));
			expect(existsSync(join(source, "document.json"))).toBe(true);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	for (const damaged of ["different bytes", "symlink", "dangling symlink"]) {
		test.skipIf(process.platform !== "darwin")(
			`an invalid shared object (${damaged}) leaves the original project and bytes in place`,
			async () => {
				const root = temp();
				try {
					const workspace = join(root, "workspace");
					const projects = join(workspace, "projects");
					const source = join(root, "old", "demo");
					const media = join(source, "media", "imported");
					mkdirSync(media, { recursive: true });
					writeFileSync(join(source, "document.json"), document());
					writeFileSync(join(media, "a.mp4"), "good");
					const objects = join(workspace, "assets", "objects");
					mkdirSync(objects, { recursive: true });
					const object = join(
						objects,
						new Bun.CryptoHasher("sha256").update("good").digest("hex"),
					);
					if (damaged === "different bytes") writeFileSync(object, "bad");
					else {
						const outside = join(root, "outside");
						if (damaged === "symlink") writeFileSync(outside, "good");
						symlinkSync(outside, object);
					}
					await expect(
						adoptProjects(join(root, "old"), projects, true, workspace),
					).rejects.toThrow("asset object");
					expect(readFileSync(join(media, "a.mp4"), "utf8")).toBe("good");
					expect(existsSync(join(source, "document.json"))).toBe(true);
					expect(existsSync(join(projects, "demo"))).toBe(false);
					expect(lstatSync(object).isSymbolicLink()).toBe(
						damaged !== "different bytes",
					);
				} finally {
					rmSync(root, { recursive: true, force: true });
				}
			},
		);
	}

	test("an interrupted result handoff resumes from the complete project with the configured output root", async () => {
		const root = temp();
		try {
			const workspace = join(root, ".fishcut");
			const projects = join(workspace, "projects");
			const from = join(root, "incoming");
			const source = join(from, "demo");
			const outputs = join(root, "results");
			const env = { HOME: root, FISHCUT_OUTPUT_DIR: outputs };
			const folder = projectOutputFolder(
				join(projects, "demo"),
				"renders",
				env,
			);
			const publish = projectOutputFolder(
				join(projects, "demo"),
				"publish",
				env,
			);
			mkdirSync(join(source, "exports"), { recursive: true });
			writeFileSync(join(source, "document.json"), document());
			writeFileSync(join(source, "exports", "final.mp4"), "new");
			mkdirSync(join(source, "publish"));
			writeFileSync(join(source, "publish", "handoff.mp4"), "ready");
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, "final.mp4"), "older");
			writeFileSync(publish, "occupant");
			await expect(
				adoptProjects(from, projects, true, workspace, env),
			).rejects.toThrow("result directory");
			expect(
				readFileSync(join(projects, "demo", "exports", "final.mp4"), "utf8"),
			).toBe("new");
			expect(readFileSync(join(folder, "final-2.mp4"), "utf8")).toBe("new");
			expect(readFileSync(publish, "utf8")).toBe("occupant");
			rmSync(publish);
			expect(
				(await adoptProjects(from, projects, false, workspace, env))[0]?.status,
			).toBe("ready");
			expect(
				(await adoptProjects(from, projects, true, workspace, env))[0]?.status,
			).toBe("moved");
			expect(readFileSync(join(folder, "final.mp4"), "utf8")).toBe("older");
			expect(readFileSync(join(folder, "final-2.mp4"), "utf8")).toBe("new");
			expect(readdirSync(folder).sort()).toEqual(["final-2.mp4", "final.mp4"]);
			expect(readFileSync(join(publish, "handoff.mp4"), "utf8")).toBe("ready");
			expect(await adoptProjects(from, projects, true, workspace, env)).toEqual(
				[],
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	// Set this to a mounted, disposable test filesystem to exercise the actual cross-device copy.
	// 9e0a3bfff: exercise combinations of ACLs, user-settable BSD flags and resource forks on the real local volume.
	test.skipIf(process.platform !== "darwin")(
		"local moves preserve each independent metadata combination",
		async () => {
			const home = temp();
			try {
				const from = join(home, "incoming");
				const project = join(from, "short");
				const workspace = join(home, ".fishcut");
				const projects = join(workspace, "projects");
				mkdirSync(project, { recursive: true });
				writeFileSync(join(project, "document.json"), document());
				const facts = (file: string) => ({
					flags: execFileSync("/usr/bin/stat", ["-f", "%Sf", file], {
						encoding: "utf8",
					}).trim(),
					acl: execFileSync("/bin/ls", ["-ledn", file], { encoding: "utf8" })
						.trimEnd()
						.split("\n")
						.slice(1),
					born: statSync(file, { bigint: true }).birthtimeNs,
				});
				const cases = [];
				for (let bits = 0; bits < 8; bits++) {
					const file = join(project, `take-${bits}.wav`);
					writeFileSync(file, "primary samples");
					if (bits & 1)
						execFileSync("/bin/chmod", [
							"+a",
							`user:${userInfo().username} allow readattr`,
							file,
						]);
					if (bits & 2) execFileSync("/usr/bin/chflags", ["hidden", file]);
					if (bits & 4)
						writeFileSync(join(file, "..namedfork", "rsrc"), `fork-${bits}`);
					const alias = join(project, `alias-${bits}.wav`);
					symlinkSync(`take-${bits}.wav`, alias);
					execFileSync("/usr/bin/xattr", [
						"-s",
						"-w",
						"org.fishcut.test",
						`alias-${bits}`,
						alias,
					]);
					cases.push({ bits, expected: facts(file) });
				}
				const [row] = await adoptProjects(from, projects, true, workspace, {
					HOME: home,
				});
				expect(row?.status).toBe("moved");
				for (const { bits, expected } of cases) {
					const file = join(projects, "short", `take-${bits}.wav`);
					expect(facts(file)).toEqual(expected);
					const alias = join(projects, "short", `alias-${bits}.wav`);
					expect(
						execFileSync(
							"/usr/bin/xattr",
							["-s", "-p", "org.fishcut.test", alias],
							{ encoding: "utf8" },
						).trim(),
					).toBe(`alias-${bits}`);
					expect(
						execFileSync("/usr/bin/xattr", [file], { encoding: "utf8" }),
					).not.toContain("org.fishcut.test");
					expect(readFileSync(file, "utf8")).toBe("primary samples");
					if (bits & 4)
						expect(
							readFileSync(join(file, "..namedfork", "rsrc"), "utf8"),
						).toBe(`fork-${bits}`);
				}
			} finally {
				rmSync(home, { recursive: true, force: true });
			}
		},
	);

	const otherVolume = process.env.FISHCUT_TEST_ADOPT_VOLUME;
	for (const crossVolume of [false, true]) {
		test.skipIf(process.platform !== "darwin" || (crossVolume && !otherVolume))(
			`adoption preserves Finder metadata and resource forks (cross-volume: ${crossVolume})`,
			async () => {
				const home = temp();
				const source = mkdtempSync(
					join(
						crossVolume && otherVolume ? otherVolume : home,
						"fishcut-adopt-source.",
					),
				);
				try {
					if (crossVolume)
						expect(statSync(source).dev).not.toBe(statSync(home).dev);
					const workspace = join(home, ".fishcut"),
						projects = join(workspace, "projects"),
						old = join(source, "demo"),
						target = join(projects, "demo");
					const rel = join("media", "imported", "clip.wav"),
						file = join(old, rel),
						moved = join(target, rel);
					const env = { HOME: home, FISHCUT_OUTPUT_DIR: join(home, "output") };
					const attr = "com.fishcut.test";
					const aclEntry = "everyone allow read";
					const aclOnly = join(dirname(file), "acl.wav"),
						movedAcl = join(dirname(moved), "acl.wav");
					const fork = (p: string) => join(p, "..namedfork", "rsrc");
					mkdirSync(dirname(file), { recursive: true });
					writeFileSync(file, "data");
					writeFileSync(aclOnly, "private media");
					execFileSync("/bin/chmod", ["+a", aclEntry, aclOnly]);
					execFileSync("/bin/chmod", ["+a", aclEntry, old]);
					writeFileSync(fork(file), "secondary bytes");
					execFileSync("/usr/bin/xattr", ["-w", attr, "tagged", file]);
					writeFileSync(join(old, "document.json"), document());
					const apply = () =>
						adoptProjects(source, projects, true, workspace, env);
					if (crossVolume) {
						mkdirSync(join(old, "publish"));
						writeFileSync(join(old, "publish", "post.mp4"), "render");
						const blocked = projectOutputFolder(target, "publish", env);
						mkdirSync(dirname(blocked), { recursive: true });
						writeFileSync(blocked, "occupied");
						await expect(apply()).rejects.toThrow("result directory");
						rmSync(blocked);
						const backupName = readdirSync(source).find((n) =>
							n.startsWith(".adopt-"),
						);
						if (!backupName) throw new Error("missing retained source");
						const retained = join(source, backupName, rel);
						execFileSync("/bin/chmod", ["-N", movedAcl]);
						await expect(apply()).rejects.toThrow(
							"ownership, ACL or flags differ",
						);
						expect(
							execFileSync(
								"/bin/ls",
								["-lde", join(dirname(retained), "acl.wav")],
								{ encoding: "utf8" },
							),
						).toContain("allow read");
						execFileSync("/bin/chmod", ["+a", aclEntry, movedAcl]);
						execFileSync("/bin/chmod", ["0600", moved]);
						await expect(apply()).rejects.toThrow("permissions differ");
						execFileSync("/bin/chmod", [
							(statSync(retained).mode & 0o7777).toString(8),
							moved,
						]);
						execFileSync("/usr/bin/xattr", ["-d", attr, moved]);
						await expect(apply()).rejects.toThrow(
							"extended attribute is missing",
						);
						expect(
							execFileSync("/usr/bin/xattr", ["-p", attr, retained], {
								encoding: "utf8",
							}).trim(),
						).toBe("tagged");
						execFileSync("/usr/bin/xattr", ["-w", attr, "tagged", moved]);
						writeFileSync(fork(moved), "different bytes");
						await expect(apply()).rejects.toThrow(
							"com.apple.ResourceFork differs",
						);
						expect(readFileSync(fork(retained), "utf8")).toBe(
							"secondary bytes",
						);
						writeFileSync(fork(moved), "secondary bytes");
					}
					expect((await apply())[0]?.status).toBe("moved");
					expect(readdirSync(source)).toEqual([]);
					expect(
						execFileSync("/bin/ls", ["-lde", movedAcl], { encoding: "utf8" }),
					).toContain("allow read");
					expect(
						execFileSync("/bin/ls", ["-lde", target], { encoding: "utf8" }),
					).toContain("allow list");
					expect(
						execFileSync("/usr/bin/xattr", ["-p", attr, moved], {
							encoding: "utf8",
						}).trim(),
					).toBe("tagged");
					expect(readFileSync(fork(moved), "utf8")).toBe("secondary bytes");
				} finally {
					rmSync(source, { recursive: true, force: true });
					rmSync(home, { recursive: true, force: true });
				}
			},
		);
	}

	test("pending schedules protect the old path, and a canceled schedule allows the saved copy and history to follow the project", async () => {
		const root = temp();
		try {
			const workspace = join(root, ".fishcut");
			const projects = join(workspace, "projects");
			const from = join(root, "old"),
				source = physicalPath(join(from, "p")),
				target = physicalPath(join(projects, "p"));
			mkdirSync(source, { recursive: true });
			writeFileSync(join(source, "document.json"), document());
			const store = new PublishingStore(join(workspace, "publishing"));
			const schedules = new ScheduleStore(store.dir);
			const copy = {
				title: "first",
				description: "my text",
				tags: ["clip"],
				pinnedComment: "pin",
			};
			store.saveCopy(source, copy, "first");
			store.saveCopy(source, { ...copy, title: "second" }, "second");
			store.update((state) => ({
				...state,
				selections: { ...state.selections, [source]: "my-channel" },
				// the folder is the first video of one 새 판 and a 새 판 of another (#2673)
				editions: { "/later": source, [source]: "/earlier" },
			}));
			const history = store.copyHistory(source);
			const queued = {
				id: "sch_sample",
				at: "2026-12-01T00:00:00Z",
				createdAt: "2026-11-12T10:00:00Z",
				project: source,
				channelId: "c",
				platform: "youtube" as const,
				title: "second",
				params: {},
				approval: "test",
				updatedAt: "2026-11-12T10:00:00Z",
			};
			for (const status of ["scheduled", "firing"] as const) {
				schedules.save({ ...queued, status });
				for (const apply of [false, true]) {
					const [row] = await adoptProjects(from, projects, apply, workspace);
					expect(row).toMatchObject({
						status: "skipped",
						reason: "active publish schedule",
					});
					expect(row?.action).toContain("sch_sample");
				}
				expect(existsSync(join(source, "document.json"))).toBe(true);
				expect(existsSync(target)).toBe(false);
			}
			schedules.save({ ...queued, status: "canceled" });
			await adoptProjects(from, projects, true, workspace);
			expect(store.copyHistory(target)).toEqual(history);
			expect(store.state().copies[target]?.title).toBe("second");
			expect(store.state().selections[target]).toBe("my-channel");
			expect(store.state().copies[source]).toBeUndefined();
			expect(store.state().editions).toEqual({
				"/later": target,
				[target]: "/earlier",
			});
			expect(schedules.list()[0]?.status).toBe("canceled");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
