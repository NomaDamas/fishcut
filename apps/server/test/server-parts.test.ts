// Unit tests of the daemon's parts: browser request checks, atomic writes and pid locks, the sha256 metadata
// cache, and the one-writer project object (autosave on every committed change, rejected batch = no write).
import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	serializeDocument,
} from "@fishcut/core/document";
import { ffmpegMissing } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { refreshAssetFacts } from "../src/asset-facts.ts";
import { type ApiError, safeDiagnostic } from "../src/errors.ts";
import { checkBrowserRequest, newToken, PortAuth } from "../src/guard.ts";
import { MediaCache, type MediaMetadata } from "../src/media-cache.ts";
import { clientPath, displayPath } from "../src/paths.ts";
import { DOCUMENT_FILE, LOCK_FILE, Project } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";
import {
	acquirePidLock,
	atomicWriteFile,
	releasePidLock,
} from "../src/storage.ts";

const SAMPLE = resolve(
	import.meta.dir,
	"../../../scripts/proof/fixtures/sample.mkv",
);
const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join("/tmp", "fc-srv."));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const runner = () =>
	new CommandRunner(createDefaultKinds(), createDefaultCommands());

describe("browser request checks (browser request checks)", () => {
	const req = (headers: Record<string, string>, method = "GET") =>
		new Request("http://127.0.0.1:4000/api/projects", { method, headers });
	test("own host and origin pass; foreign host, origin and cross-site fetches are refused", () => {
		expect(
			checkBrowserRequest(req({ host: "127.0.0.1:4000" }), 4000),
		).toBeUndefined();
		expect(
			checkBrowserRequest(
				req({ host: "localhost:4000", origin: "http://localhost:4000" }),
				4000,
			),
		).toBeUndefined();
		expect(
			checkBrowserRequest(req({ host: "evil.test:4000" }), 4000)?.body.code,
		).toBe("forbidden_host");
		expect(
			checkBrowserRequest(req({ host: "127.0.0.1:4001" }), 4000)?.body.code,
		).toBe("forbidden_host");
		expect(
			checkBrowserRequest(
				req({ host: "127.0.0.1:4000", origin: "http://127.0.0.1:4001" }),
				4000,
			)?.body.code,
		).toBe("forbidden_origin");
		expect(
			checkBrowserRequest(
				req({ host: "127.0.0.1:4000", "sec-fetch-site": "same-site" }),
				4000,
			)?.body.code,
		).toBe("forbidden_fetch_site");
		expect(
			checkBrowserRequest(
				req({
					host: "127.0.0.1:4000",
					"sec-fetch-site": "cross-site",
					"sec-fetch-mode": "navigate",
					"sec-fetch-dest": "document",
				}),
				4000,
			),
		).toBeUndefined();
		expect(
			checkBrowserRequest(
				req(
					{
						host: "127.0.0.1:4000",
						"sec-fetch-site": "cross-site",
						"sec-fetch-mode": "navigate",
						"sec-fetch-dest": "document",
					},
					"POST",
				),
				4000,
			)?.body.code,
		).toBe("forbidden_fetch_site");
	});
	test("an explicit public origin can pass through a Tailscale reverse proxy", () => {
		const origin = "https://fishcut.example.ts.net";
		expect(
			checkBrowserRequest(
				req({ host: "fishcut.example.ts.net", origin }),
				4000,
				{
					allowedHosts: ["fishcut.example.ts.net"],
					allowedOrigins: [origin],
				},
			),
		).toBeUndefined();
		expect(
			checkBrowserRequest(
				req({
					host: "fishcut.example.ts.net",
					origin: "https://other.example.ts.net",
				}),
				4000,
				{ allowedHosts: ["fishcut.example.ts.net"], allowedOrigins: [origin] },
			)?.body.code,
		).toBe("forbidden_origin");
	});
});

test("daemon diagnostics redact credentials and local paths", () => {
	const message = safeDiagnostic(
		"authorization: Bearer secret-value at /tmp/fishcut/private/file.json",
	);
	expect(message).not.toContain("secret-value");
	expect(message).not.toContain("/tmp/fishcut");
	expect(message).toContain("<path>");
	const named = safeDiagnostic('{"dbPassword":"HEADaaa&b TAILccc"} refused');
	expect(named).toBe('{"dbPassword":"<redacted>"} refused');
});

describe("port auth: token and window sessions", () => {
	const at = (path: string, headers: Record<string, string> = {}) =>
		new Request(`http://127.0.0.1:4000${path}`, { headers });
	const launchWith = (auth: PortAuth, key: string, method = "GET") =>
		auth.launch(
			new Request(`http://127.0.0.1:4000/launch?key=${key}`, { method }),
		);
	const cookieOf = (r: Response | undefined) =>
		(r?.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	test("sessions and the launch key live in one daemon's memory: a new start (new PortAuth) knows none of them", () => {
		const token = newToken();
		const first = new PortAuth(token, () => 4000);
		const res = launchWith(first, first.launchKey);
		expect(res?.status).toBe(303);
		const cookie = cookieOf(res);
		expect(cookie.startsWith("fishcut_session_4000=")).toBe(true);
		expect(first.check(at("/api/projects", { cookie }))).toBeUndefined();
		expect(first.sessions).toBe(1);
		const restarted = new PortAuth(token, () => 4000);
		expect(restarted.check(at("/api/projects", { cookie }))?.body.code).toBe(
			"session_invalid",
		);
		expect(restarted.sessions).toBe(0);
		// the old start's launch address opens nothing on the new start
		expect(restarted.launchKey).not.toBe(first.launchKey);
		const old = launchWith(restarted, first.launchKey);
		expect(old?.status).toBe(401);
		expect(old?.headers.get("set-cookie")).toBeNull();
		expect(restarted.sessions).toBe(0);
	});

	test("the launch address opens a window every time; the token, the old forms, a missing key or a non-GET are 401", async () => {
		const token = newToken();
		const auth = new PortAuth(token, () => 4000);
		const code = async (r: Response | undefined) =>
			r?.status === 401
				? ((await r.json()) as { error: { code: string } }).error.code
				: r?.status;
		const key = auth.launchKey;
		expect(key).toMatch(/^[0-9a-f]{64}$/);
		expect(key).not.toBe(token);
		const ok = launchWith(auth, key);
		expect(ok?.status).toBe(303);
		expect(ok?.headers.get("location")).toBe("/");
		expect(ok?.headers.get("cache-control")).toBe("no-store");
		expect(ok?.headers.get("referrer-policy")).toBe("no-referrer");
		for (const h of [
			ok?.headers.get("location"),
			ok?.headers.get("set-cookie"),
		])
			expect(h ?? "").not.toContain(token);
		// opened again (refresh, bookmark, a second tab): another fresh session, and both stay valid
		const again = launchWith(auth, key);
		expect(again?.status).toBe(303);
		expect(cookieOf(again)).not.toBe(cookieOf(ok));
		for (const cookie of [cookieOf(ok), cookieOf(again)])
			expect(auth.check(at("/api/projects", { cookie }))).toBeUndefined();
		expect(auth.launchKey).toBe(key);
		expect(await code(launchWith(auth, token))).toBe("launch_invalid"); // the token is no launch key
		expect(await code(launchWith(auth, key, "POST"))).toBe("launch_invalid");
		expect(await code(auth.launch(at(`/launch?token=${token}`)))).toBe(
			"launch_invalid",
		); // the oldest form
		expect(await code(auth.launch(at(`/launch?nonce=${key}`)))).toBe(
			"launch_invalid",
		); // the single-use form before #1611
		expect(await code(auth.launch(at("/launch")))).toBe("launch_invalid");
		expect(auth.launch(at("/api/projects"))).toBeUndefined();
		expect(auth.sessions).toBe(2);
	});

	test("a configured public origin opens directly without a launch key or cookie", () => {
		const auth = new PortAuth(
			newToken(),
			() => 4000,
			"https://fishcut.example.ts.net",
		);
		const publicRequest = new Request("http://127.0.0.1:4000/api/projects", {
			headers: {
				host: "fishcut.example.ts.net",
				origin: "https://fishcut.example.ts.net",
			},
		});
		expect(auth.check(publicRequest)).toBeUndefined();
		expect(auth.sessions).toBe(0);
		expect(
			auth.check(
				new Request("http://127.0.0.1:4000/api/projects", {
					headers: { host: "fishcut.example.ts.net" },
				}),
			),
		).toBeUndefined();
		expect(
			auth.check(
				new Request("http://127.0.0.1:4000/api/projects", {
					headers: {
						host: "fishcut.example.ts.net",
						origin: "https://other.example",
					},
				}),
			)?.body.code,
		).toBe("token_required");
	});
});

describe("storage", () => {
	test("atomicWriteFile replaces the file and leaves no temp file", () => {
		const d = temp();
		const f = join(d, "a", "doc.json");
		atomicWriteFile(f, "one");
		atomicWriteFile(f, "two");
		expect(readFileSync(f, "utf8")).toBe("two");
		expect(readdirSync(join(d, "a"))).toEqual(["doc.json"]);
	});

	test("an OS short write preserves the old bytes and cleans up the temporary file", () => {
		const dir = temp();
		const file = join(dir, "document.json");
		const original = '{"name":"old"}';
		writeFileSync(file, original);
		// Limit file size only in the child. Its old target fits; the replacement exceeds even a 1 KiB block.
		const result = Bun.spawnSync([
			"sh",
			"-c",
			'trap "" XFSZ; ulimit -f 1 || exit 1; exec "$@"',
			"limit",
			process.execPath,
			"-e",
			`
				const {atomicWriteFile} = await import(process.argv[1]);
				try { atomicWriteFile(process.argv[2], "한".repeat(2048)); }
				catch (error) { if (error.code === "EFBIG") process.exit(42); throw error; }
			`,
			resolve(import.meta.dir, "../src/storage.ts"),
			file,
		]);
		expect(result.exitCode).toBe(42);
		expect(readFileSync(file, "utf8")).toBe(original);
		expect(readdirSync(dir)).toEqual(["document.json"]);
	});

	test("a pid lock is exclusive, a dead holder's lock is taken over, release removes only our own", () => {
		const d = temp();
		const lock = join(d, "x.lock");
		expect(acquirePidLock(lock)).toBeUndefined();
		expect(acquirePidLock(lock)).toBeUndefined(); // ours already
		writeFileSync(lock, String(process.ppid)); // a live other process
		expect(acquirePidLock(lock)).toBe(process.ppid);
		releasePidLock(lock);
		expect(existsSync(lock)).toBe(true);
		writeFileSync(lock, "999999"); // dead
		expect(acquirePidLock(lock)).toBeUndefined();
		releasePidLock(lock);
		expect(existsSync(lock)).toBe(false);
	});
});

describe("media metadata cache", () => {
	test("probes once per content: same bytes under another path come from the cache", async () => {
		const d = temp();
		copyFileSync(SAMPLE, join(d, "a.mkv"));
		copyFileSync(SAMPLE, join(d, "b.mkv"));
		let probes = 0;
		const fake = async (): Promise<MediaMetadata> => {
			probes++;
			return {
				duration_us: 1_000_000,
				width: 180,
				height: 320,
				has_video: true,
				has_audio: true,
				has_alpha: false,
				rotation: 0,
				container: "matroska",
			};
		};
		const cache = new MediaCache(join(d, "cache"), fake);
		const a = await cache.get(join(d, "a.mkv"));
		const b = await cache.get(join(d, "b.mkv"));
		expect(probes).toBe(1);
		expect(a.cached).toBe(false);
		expect(b.cached).toBe(true);
		expect(b.sha256).toBe(a.sha256);
		expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(existsSync(cache.entryPath(a.sha256))).toBe(true);
		// a fresh cache object on the same folder (a new worker process) still hits
		const again = await new MediaCache(join(d, "cache"), fake).get(
			join(d, "a.mkv"),
		);
		expect(again.cached).toBe(true);
		expect(probes).toBe(1);
	});

	test.skipIf(ffmpegMissing() !== undefined)(
		"the real ffprobe reads size, duration and audio of the fixture",
		async () => {
			const d = temp();
			const m = await new MediaCache(join(d, "cache")).get(SAMPLE);
			expect(m.metadata).toMatchObject({
				width: 180,
				height: 320,
				has_video: true,
				has_audio: true,
				has_alpha: false,
				rotation: 0,
			});
			expect(Math.abs((m.metadata.duration_us ?? 0) - 1_000_000)).toBeLessThan(
				50_000,
			);
		},
	);
});

describe("project: one writer, autosave", () => {
	test("a background probe corrects only assets whose source and size still match", async () => {
		const dir = temp();
		const project = Project.open(dir, runner(), { create: true });
		try {
			writeFileSync(join(dir, "clip.mp4"), "fixture");
			const source = {
				root: "project",
				path: "clip.mp4",
				sha256: new Bun.CryptoHasher("sha256").update("fixture").digest("hex"),
			};
			const added = project.apply({
				actor: "human",
				label: "add media",
				commands: ["asset_first", "asset_second"].map((id) => ({
					type: "asset.add",
					params: {
						id,
						kind: "video",
						name: id,
						source,
						props: {
							width: 320,
							height: 180,
							duration_us: 1_000_000,
							has_audio: false,
						},
					},
				})),
			});
			expect(added.ok ? [] : added.errors).toEqual([]);
			const cache = new MediaCache(join(dir, "cache"), async () => {
				// A user changes the first asset while the probe is reading the file.
				expect(
					project.apply({
						actor: "human",
						label: "change size",
						commands: [
							{
								type: "asset.refresh_props",
								params: {
									asset_id: "asset_first",
									props: { width: 100, height: 100 },
								},
							},
						],
					}).ok,
				).toBe(true);
				return {
					container: "mp4",
					rotation: 90,
					width: 180,
					height: 320,
					has_video: true,
					has_audio: false,
					has_alpha: false,
				};
			});
			expect(await refreshAssetFacts(project, cache)).toBe(1);
			expect(
				project.doc.assets.map((a) => [a.props.width, a.props.height]),
			).toEqual([
				[100, 100],
				[180, 320],
			]);
			project.undo();
			expect(
				project.doc.assets.map((a) => [a.props.width, a.props.height]),
			).toEqual([
				[100, 100],
				[320, 180],
			]);
		} finally {
			project.close();
		}
	});

	test("create writes document.json; each commit, undo and redo saves; a rejected batch writes nothing", () => {
		const d = join(temp(), "p");
		const reg = new ProjectRegistry(runner());
		const { project } = reg.open(d, { create: true, name: "t" });
		const file = join(project.dir, DOCUMENT_FILE);
		const saved = () => JSON.parse(readFileSync(file, "utf8"));
		expect(saved().name).toBe("t");
		expect(existsSync(join(project.dir, LOCK_FILE))).toBe(true);

		const add = { type: "track.add", params: { id: "trk_v", type: "visual" } };
		expect(project.apply({ commands: add, actor: "ai", label: "add" }).ok).toBe(
			true,
		);
		expect(saved().tracks).toHaveLength(1);
		const mtime = statSync(file).mtimeMs;
		const r = project.apply({
			commands: [
				{ type: "track.add", params: { id: "trk_w", type: "visual" } },
				add,
			],
			actor: "ai",
			label: "bad",
		});
		expect(r.ok).toBe(false);
		expect(statSync(file).mtimeMs).toBe(mtime);
		expect(saved().tracks).toHaveLength(1);
		project.undo();
		expect(saved().tracks).toHaveLength(0);
		project.redo();
		expect(saved().tracks).toHaveLength(1);
		expect(project.revision).toBe(3);

		// the same folder opened again is the same project (CLI and windows share one history)
		expect(reg.open(d).project).toBe(project);
		// another daemon (another registry) cannot open it while we hold it
		const other = new ProjectRegistry(runner());
		writeFileSync(join(project.dir, LOCK_FILE), String(process.ppid));
		expect(() => other.open(d)).toThrow(/another daemon/);
		writeFileSync(join(project.dir, LOCK_FILE), String(process.pid));
		reg.closeAll();
		expect(existsSync(join(project.dir, LOCK_FILE))).toBe(false);
		const reopened = Project.open(project.dir, runner());
		expect(reopened.doc.tracks).toHaveLength(1);
		reopened.close();
	});

	test.skipIf(process.getuid?.() === 0)(
		"first save failure refuses creation, releases the lock and permits a retry",
		() => {
			const dir = temp();
			mkdirSync(join(dir, ".fishcut"));
			const registry = new ProjectRegistry(runner());
			chmodSync(dir, 0o555);
			try {
				expect(() => registry.open(dir, { create: true })).toThrow(
					/could not be saved/,
				);
				expect(registry.list()).toHaveLength(0);
				expect(existsSync(join(dir, DOCUMENT_FILE))).toBe(false);
				expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
			} finally {
				chmodSync(dir, 0o755);
			}
			expect(registry.open(dir, { create: true }).opened).toBe(true);
			expect(existsSync(join(dir, DOCUMENT_FILE))).toBe(true);
			registry.closeAll();
		},
	);

	test("close keeps an unsaved project open and retries the save before releasing it", () => {
		const root = temp();
		const dir = join(root, "managed");
		const registry = new ProjectRegistry(runner(), undefined, undefined, root);
		const { project } = registry.open(dir, { create: true, name: "before" });
		const file = project.documentPath;
		renameSync(file, `${file}.before`);
		mkdirSync(file);
		project.apply({
			commands: { type: "document.set_name", params: { name: "after" } },
			actor: "human",
			label: "rename",
		});
		expect(project.unsaved).toBe(true);
		expect(() => registry.close(project.id)).toThrow(/could not be saved/);
		expect(registry.get(project.id)).toBe(project);
		expect(existsSync(join(dir, LOCK_FILE))).toBe(true);
		rmdirSync(file);
		renameSync(`${file}.before`, file);
		registry.close(project.id);
		expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
		const reopened = registry.open(dir).project;
		expect(reopened.doc.name).toBe("after");
		reopened.undo();
		expect(reopened.doc.name).toBe("before");
		registry.closeAll();
	});

	// 8f12dc89d: any subset of stale video sizes refreshes in one undoable change.
	test("refreshing project video sizes is idempotent and one undo restores every original size", async () => {
		const kinds = createDefaultKinds();
		for (let stale = 0; stale < 8; stale++) {
			const dir = temp();
			const sizes: [number, number][] = [
				[320, 180],
				[1080, 1920],
				[640, 480],
			];
			const probes = new Map<string, [number, number]>();
			const assets = sizes.map(([width, height], i) => {
				const path = `video-${i}.mp4`;
				const bytes = `fixture ${i}`;
				probes.set(join(dir, path), [width, height]);
				writeFileSync(join(dir, path), bytes);
				return createAsset(kinds, {
					id: `video_${i}`,
					kind: "video",
					source: {
						root: "project",
						path,
						sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
					},
					props: {
						duration_us: 1_000_000,
						width: stale & (1 << i) ? height : width,
						height: stale & (1 << i) ? width : height,
					},
				});
			});
			writeFileSync(
				join(dir, DOCUMENT_FILE),
				serializeDocument({
					...createDocument({ name: "Portrait clips" }),
					assets,
				}),
			);
			const project = Project.open(dir, runner());
			try {
				const cache = new MediaCache(join(dir, "cache"), async (path) => {
					const size = probes.get(path);
					if (!size) throw new Error(`unexpected probe: ${path}`);
					const [width, height] = size;
					return {
						width,
						height,
						rotation: 0,
						has_video: true,
						has_audio: false,
						has_alpha: false,
						container: "mp4",
					};
				});
				const count = sizes.filter((_, i) => stale & (1 << i)).length;
				const before = project.revision;
				expect(await refreshAssetFacts(project, cache)).toBe(count);
				expect(
					project.doc.assets.map((a) => [a.props.width, a.props.height]),
				).toEqual(sizes);
				expect(await refreshAssetFacts(project, cache)).toBe(0);
				expect(project.revision).toBe(before + Number(count > 0));
				if (count > 0) {
					project.undo();
					expect(project.doc.assets).toEqual(assets);
				}
			} finally {
				project.close();
			}
		}
	});

	test("an invalid document.json is refused with its validation errors", () => {
		const d = temp();
		writeFileSync(join(d, DOCUMENT_FILE), JSON.stringify({ schema: "nope" }));
		try {
			Project.open(d, runner());
			throw new Error("should not open");
		} catch (error) {
			expect((error as { body?: { code: string } }).body?.code).toBe(
				"document_invalid",
			);
		}
	});
});

describe("client folder paths (#1008)", () => {
	const env = { HOME: "/tmp/fc-home-x" } as NodeJS.ProcessEnv;
	// a11b51b92: display and re-open any valid home-relative spelling without changing its target.
	test("generated client paths round-trip their home-relative display", () => {
		for (const first of ["Movies", "프로젝트", "two words"]) {
			for (const tail of [
				first,
				`${first}/folder`,
				`${first}/./nested/../clip`,
			]) {
				const absolute = resolve(env.HOME ?? "/", tail);
				expect(clientPath(`~/${tail}`, env)).toBe(absolute);
				expect(clientPath(displayPath(absolute, env), env)).toBe(absolute);
				expect(() => clientPath(tail, env)).toThrow();
			}
		}
	});
	// d7a755d5b: paths through an alias whose final directory is missing keep their requested spelling in recovery.
	test("missing project recovery names the chosen alias for each generated leaf", () => {
		const parent = temp();
		const physical = join(parent, "owned");
		mkdirSync(physical);
		const registry = new ProjectRegistry(runner());
		for (const nickname of ["shortcut", "로컬 폴더"]) {
			const alias = join(parent, nickname);
			symlinkSync(physical, alias, "dir");
			for (const leaf of ["missing", "nested/another"]) {
				const requested = join(alias, leaf);
				let failure: ApiError | undefined;
				try {
					registry.open(requested);
				} catch (error) {
					failure = error as ApiError;
				}
				expect(failure?.body.code).toBe("project_not_found");
				expect(failure?.body.next_argv?.slice(-2)).toEqual([
					"create",
					requested,
				]);
				expect(existsSync(requested)).toBe(false);
			}
		}
	});
	test("~/x is under HOME, .. is resolved", () => {
		expect(clientPath("~/Movies/a", env)).toBe("/tmp/fc-home-x/Movies/a");
		expect(clientPath("/tmp/a/../b", env)).toBe("/tmp/b");
	});
	test("a relative path or ~user is refused with path_not_absolute (400)", () => {
		for (const bad of ["Movies/a", "./a", "", "~bob/a"]) {
			try {
				clientPath(bad, env);
				throw new Error("no error");
			} catch (e) {
				expect((e as ApiError).status).toBe(400);
				expect((e as ApiError).body.code).toBe("path_not_absolute");
			}
		}
	});
	test("#1012: a path under HOME is shown with ~; others as they are", () => {
		expect(displayPath("/tmp/fc-home-x/shorts/qa", env)).toBe("~/shorts/qa");
		expect(displayPath("/tmp/fc-home-x", env)).toBe("~");
		expect(displayPath("/tmp/fc-home-xy/a", env)).toBe("/tmp/fc-home-xy/a");
		expect(displayPath("/private/tmp/a", env)).toBe("/private/tmp/a");
	});
});
