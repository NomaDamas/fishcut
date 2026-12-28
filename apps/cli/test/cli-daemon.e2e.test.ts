// End to end through the real daemon (apps/server/main.ts) and the real CLI (apps/cli/main.ts) as processes, on
// a temp data folder, socket and free 127.0.0.1 port. The second client is plain HTTP + server-sent events, the
// way the web app talks to the daemon.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { hashDocument } from "../../../scripts/proof/e2e/document-hash.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	rawRequest,
	readEvents,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const track = (id: string, type = "visual") => ({
	type: "track.add",
	params: { id, type },
});

let root: string;
let daemon: RunningDaemon;
let project: string;
let projectId: string;
const docFile = () => join(project, "document.json");
const readDoc = () => JSON.parse(readFileSync(docFile(), "utf8"));
const bearer = () => ({ authorization: `Bearer ${daemon.token}` });
/** A window session the way a browser gets one: a launch URL from the CLI, open it, keep the cookie it sets. */
async function windowSession(): Promise<{ header: string; value: string }> {
	const web = await cli(daemon.dataDir, ["web-url", "--json", "--no-start"]);
	const r = await fetch(web.json.url, {
		redirect: "manual",
	});
	expect(r.status).toBe(303);
	const header = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	return { header, value: header.slice(header.indexOf("=") + 1) };
}
const http = (path: string, init: RequestInit = {}) =>
	fetch(`${daemon.url}${path}`, { ...init, headers: bearer() }).then(
		async (r) => ({
			status: r.status,
			body: (await r.json()) as {
				ok: boolean;
				// biome-ignore lint/suspicious/noExplicitAny: test reads the daemon's JSON
				[key: string]: any;
			},
		}),
	);

beforeAll(async () => {
	root = tempDir();
	daemon = await startDaemon(root);
	project = join(root, "proj");
	const created = await cli(daemon.dataDir, [
		"create",
		project,
		"--name",
		"fixture",
		"--json",
		"--no-start",
	]);
	expect(created.code).toBe(0);
	projectId = created.json.project.id;
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

describe("daemon + CLI", () => {
	test("/health answers the build id (git sha + start time) on the socket and on the port", async () => {
		const sha = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: REPO })
			.stdout.toString()
			.trim();
		const viaCli = await cli(daemon.dataDir, [
			"health",
			"--json",
			"--no-start",
		]);
		expect(viaCli.code).toBe(0);
		expect(viaCli.json.build_id).toBe(
			`${sha.slice(0, 12)}-${Date.parse(viaCli.json.started_at)}`,
		);
		expect(viaCli.json.git_sha).toBe(sha);
		expect(viaCli.json.started).toBe(false);
		const viaPort = (await fetch(`${daemon.url}/health`, {
			headers: bearer(),
		}).then((r) => r.json())) as { build_id: string };
		expect(viaPort.build_id).toBe(viaCli.json.build_id);
		const info = JSON.parse(
			readFileSync(join(daemon.dataDir, "daemon.json"), "utf8"),
		);
		expect(info.build_id).toBe(viaCli.json.build_id);
	});

	test("phone devices lists project grants without starting a LAN listener", async () => {
		const run = (args: string[]) =>
			cli(daemon.dataDir, [
				"phone",
				...args,
				"--project",
				project,
				"--json",
				"--no-start",
			]);
		const list = await run(["devices"]);
		expect(list.code).toBe(0);
		expect(list.json.devices).toEqual([]);
		expect((await run(["revoke"])).json.error.code).toBe("usage");
		expect((await run(["revoke", "unknown"])).json.error.code).toBe(
			"not_found",
		);
		expect(existsSync(join(daemon.dataDir, "phone-pairing.json"))).toBe(false);
	});

	test("workspace phones can be managed without opening a project", async () => {
		const args = ["phone", "devices", "--workspace", "--json", "--no-start"];
		const list = await cli(daemon.dataDir, args);
		expect(list.code).toBe(0);
		expect(list.json.devices).toEqual([]);
		const mixed = await cli(daemon.dataDir, [...args, "--project", project]);
		expect(mixed.json.error.code).toBe("usage");
		expect(existsSync(join(daemon.dataDir, "phone-pairing.json"))).toBe(false);
	});

	test("the socket is mode 0600 and its folder 0700", () => {
		expect(statSync(daemon.socket).mode & 0o777).toBe(0o600);
		expect(statSync(daemon.dataDir).mode & 0o777).toBe(0o700);
	});

	// covers(command): track-add
	test("a CLI edit is applied through the daemon and autosaved to document.json", async () => {
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			"apply",
			JSON.stringify([track("trk_main")]),
			"--json",
		]);
		expect(r.code).toBe(0);
		expect(r.json.changed_ids).toEqual(["trk_main"]);
		expect(r.json.entry.actor).toBe("ai");
		expect(readDoc().tracks.map((t: { id: string }) => t.id)).toEqual([
			"trk_main",
		]);
		const shown = await cli(daemon.dataDir, [
			"--project",
			project,
			"show",
			"--doc",
			"--json",
		]);
		expect(shown.json.doc).toEqual(readDoc());
		expect(shown.json.project.saved_revision).toBe(shown.json.project.revision);
	});

	test("a malformed batch is rejected whole: no change in memory or on disk, a machine-readable error", async () => {
		const before = readFileSync(docFile(), "utf8");
		const mtime = statSync(docFile()).mtimeMs;
		const rev = (
			await cli(daemon.dataDir, ["--project", project, "show", "--json"])
		).json.project.revision;
		// first command is fine, second conflicts (same id), third is unknown: nothing may land
		const batch = [
			track("trk_new"),
			track("trk_main"),
			{ type: "segment.fly" },
		];
		const r = await cli(
			daemon.dataDir,
			["--project", project, "apply", "--json"],
			{ stdin: JSON.stringify(batch) },
		);
		expect(r.code).toBe(1);
		expect(r.json.ok).toBe(false);
		expect(r.json.error).toMatchObject({
			code: "batch_rejected",
			retryable: false,
			next_command: "bun apps/cli/main.ts commands",
		});
		expect(r.json.error.details[0]).toMatchObject({
			index: 1,
			code: "conflict",
			path: "params.id",
		});
		expect(readFileSync(docFile(), "utf8")).toBe(before);
		expect(statSync(docFile()).mtimeMs).toBe(mtime);
		const after = (
			await cli(daemon.dataDir, ["--project", project, "show", "--json"])
		).json.project;
		expect(after.revision).toBe(rev);
		expect(
			after.undo.some((e: { commands: string[] }) =>
				e.commands.includes("segment.fly"),
			),
		).toBe(false);

		const notJson = await cli(daemon.dataDir, [
			"--project",
			project,
			"apply",
			"[{",
			"--json",
		]);
		expect(notJson.code).toBe(1);
		expect(notJson.json.error).toMatchObject({
			code: "bad_json",
			retryable: false,
		});
		const human = await cli(daemon.dataDir, [
			"--project",
			project,
			"apply",
			JSON.stringify(batch),
		]);
		expect(human.code).toBe(1);
		expect(human.stderr).toContain("error batch_rejected");
		expect(human.stderr).toContain("next: bun apps/cli/main.ts commands");
		expect(readFileSync(docFile(), "utf8")).toBe(before);
	});

	test("--dry-run returns the would-be result and leaves memory and disk alone", async () => {
		const before = readFileSync(docFile(), "utf8");
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			"apply",
			JSON.stringify(track("trk_dry")),
			"--dry-run",
			"--json",
		]);
		expect(r.code).toBe(0);
		expect(r.json.dry_run).toBe(true);
		expect(r.json.changed_ids).toEqual(["trk_dry"]);
		expect(r.json.entry).toBeNull();
		expect(readFileSync(docFile(), "utf8")).toBe(before);
	});

	test("--base-revision: dry run and apply with the base show printed, a stale base changes nothing (#1889)", async () => {
		const run = (...args: string[]) =>
			cli(daemon.dataDir, ["--project", project, ...args]);
		const shown = await run("show", "--json");
		const base = shown.json.project.base_revision as string;
		expect(base).toMatch(/^[0-9a-f]{8}#[0-9]+$/);
		expect((await run("show")).stdout).toContain(`base revision ${base}`);
		const dry = await run(
			"apply",
			JSON.stringify(track("trk_base")),
			"--base-revision",
			base,
			"--dry-run",
			"--json",
		);
		expect(dry.code).toBe(0);
		expect(dry.json.base_revision).toBe(base);
		const before = readFileSync(docFile(), "utf8");
		const applied = await run(
			"apply",
			JSON.stringify(track("trk_base")),
			"--base-revision",
			base,
		);
		expect(applied.code).toBe(0);
		expect(applied.stdout).toContain("base revision");
		const after = readFileSync(docFile(), "utf8");
		expect(after).not.toBe(before);
		// the same base again: the document moved, so nothing is applied
		const stale = await run(
			"apply",
			JSON.stringify(track("trk_base_stale")),
			"--base-revision",
			base,
			"--json",
		);
		expect(stale.code).not.toBe(0);
		expect(stale.stdout + stale.stderr).toContain("revision_changed");
		expect(readFileSync(docFile(), "utf8")).toBe(after);
		// the help names the flag
		expect((await run("--help")).stdout).toContain("--base-revision");
	});

	// covers(command): ai-edit-undoable-in-ui, undo-ai-turn-one-entry, undo-redo
	test("a second client (HTTP + events) sees the CLI edit and undoes the whole AI turn", async () => {
		// the event stream authenticates by cookie, as a browser's EventSource would after the launch URL
		const session = await windowSession();
		const events = await fetch(
			`${daemon.url}/api/projects/${projectId}/events`,
			{ headers: { cookie: session.header } },
		);
		expect(events.status).toBe(200);
		const seen = readEvents(
			events,
			(list) => list.filter((e) => e.event === "committed").length >= 3,
		);
		// one AI turn = two batches with the same group
		for (const id of ["trk_turn_a", "trk_turn_b"]) {
			const r = await cli(daemon.dataDir, [
				"--project",
				project,
				"apply",
				JSON.stringify(track(id)),
				"--group",
				"turn-1",
				"--json",
			]);
			expect(r.code).toBe(0);
		}
		const view = await http(`/api/projects/${projectId}`);
		expect(view.body.doc.tracks.map((t: { id: string }) => t.id)).toContain(
			"trk_turn_b",
		);

		const undo = await http(`/api/projects/${projectId}/undo`, {
			method: "POST",
		});
		expect(undo.status).toBe(200);
		expect(undo.body.undone.map((e: { group: string }) => e.group)).toEqual([
			"turn-1",
			"turn-1",
		]);

		const list = await seen;
		const committed = list
			.filter((e) => e.event === "committed")
			.map(
				(e) =>
					e.data as {
						reason: string;
						changed_ids: string[];
						entry: { group: string } | null;
					},
			);
		expect(list[0]?.event).toBe("hello");
		expect(committed[0]).toMatchObject({
			reason: "commit",
			changed_ids: ["trk_turn_a"],
			entry: { group: "turn-1" },
		});
		expect(committed[1]?.changed_ids).toEqual(["trk_turn_b"]);
		expect(committed[2]?.reason).toBe("undo");
		expect(committed[2]?.changed_ids.sort()).toEqual([
			"trk_turn_a",
			"trk_turn_b",
		]);

		const ids = readDoc().tracks.map((t: { id: string }) => t.id);
		expect(ids).not.toContain("trk_turn_a");
		expect(ids).not.toContain("trk_turn_b");
		const redo = await cli(daemon.dataDir, [
			"--project",
			project,
			"redo",
			"--json",
		]);
		expect(redo.json.redone).toHaveLength(2);
		expect(readDoc().tracks.map((t: { id: string }) => t.id)).toContain(
			"trk_turn_b",
		);
	});

	test("the HTTP port refuses foreign Host, Origin and cross-site fetches; shutdown is socket-only", async () => {
		const port = daemon.port;
		const ok = await rawRequest(port, [
			"GET /health HTTP/1.1",
			`Host: 127.0.0.1:${port}`,
			`Authorization: Bearer ${daemon.token}`,
		]);
		expect(ok.status).toBe(200);
		const host = await rawRequest(port, [
			"GET /health HTTP/1.1",
			"Host: evil.example:80",
		]);
		expect(host.status).toBe(403);
		expect(host.body).toContain("forbidden_host");
		const rebind = await rawRequest(port, [
			"GET /health HTTP/1.1",
			`Host: evil.example:${port}`,
		]);
		expect(rebind.status).toBe(403);
		const origin = await rawRequest(port, [
			`POST /api/projects/${projectId}/undo HTTP/1.1`,
			`Host: 127.0.0.1:${port}`,
			"Origin: http://evil.example",
			"Content-Length: 0",
		]);
		expect(origin.status).toBe(403);
		expect(origin.body).toContain("forbidden_origin");
		const otherPort = await rawRequest(port, [
			"GET /api/projects HTTP/1.1",
			`Host: localhost:${port}`,
			`Origin: http://localhost:${port + 1}`,
		]);
		expect(otherPort.status).toBe(403);
		const crossSite = await rawRequest(port, [
			"GET /api/projects HTTP/1.1",
			`Host: localhost:${port}`,
			"Sec-Fetch-Site: cross-site",
			"Sec-Fetch-Mode: cors",
		]);
		expect(crossSite.status).toBe(403);
		expect(crossSite.body).toContain("forbidden_fetch_site");
		const navigation = await rawRequest(port, [
			"GET /health HTTP/1.1",
			`Host: localhost:${port}`,
			"Sec-Fetch-Site: cross-site",
			"Sec-Fetch-Mode: navigate",
			"Sec-Fetch-Dest: document",
			`Cookie: ${(await windowSession()).header}`,
		]);
		expect(navigation.status).toBe(200);
		// the header checks come first: a foreign host is refused even with the right token
		const hostWithToken = await rawRequest(port, [
			"GET /health HTTP/1.1",
			"Host: evil.example:80",
			`Authorization: Bearer ${daemon.token}`,
		]);
		expect(hostWithToken.status).toBe(403);
		const shutdown = await http("/api/shutdown", { method: "POST" });
		expect(shutdown.status).toBe(403);
		expect(shutdown.body.error.code).toBe("socket_only");
		expect(
			(await cli(daemon.dataDir, ["health", "--json", "--no-start"])).code,
		).toBe(0);
	});

	// covers(command): insert-video
	test("a heavy job runs in a worker, reports progress, and writes its result back into history", async () => {
		mkdirSync(join(project, "media"), { recursive: true });
		copyFileSync(
			join(REPO, "scripts/proof/fixtures/sample.mkv"),
			join(project, "media/a.mkv"),
		);
		copyFileSync(
			join(REPO, "scripts/proof/fixtures/sample.mkv"),
			join(project, "media/b.mkv"),
		);
		const placeholder = (id: string) => ({
			type: "segment.add",
			params: {
				track_id: "trk_main",
				id: `seg_${id}`,
				at_us: id === "a" ? 0 : 2_000_000,
				duration_us: 1_000_000,
				asset: {
					id: `asset_ph_${id}`,
					kind: "placeholder",
					props: { for_kind: "video", label: "importing" },
					provenance: { provider: "import", recipe_hash: "c".repeat(64) },
				},
			},
		});
		expect(
			(
				await cli(daemon.dataDir, [
					"--project",
					project,
					"apply",
					JSON.stringify([placeholder("a"), placeholder("b")]),
					"--json",
				])
			).code,
		).toBe(0);
		// an edit after the insert: the result must survive undoing it
		expect(
			(
				await cli(daemon.dataDir, [
					"--project",
					project,
					"apply",
					JSON.stringify(track("trk_after")),
					"--json",
				])
			).code,
		).toBe(0);

		const events = await fetch(
			`${daemon.url}/api/projects/${projectId}/events`,
			{ headers: bearer() },
		);
		const seen = readEvents(events, (list) =>
			list.some(
				(e) =>
					e.event === "job" && (e.data as { status: string }).status === "done",
			),
		);
		const a = await cli(daemon.dataDir, [
			"--project",
			project,
			"job",
			"media.probe",
			"--params",
			JSON.stringify({ placeholder_id: "asset_ph_a", path: "media/a.mkv" }),
			"--wait",
			"--json",
		]);
		expect(a.code).toBe(0);
		expect(a.json.job.status).toBe("done");
		expect(a.json.job.result).toMatchObject({
			cached: false,
			metadata: { width: 180, height: 320, has_audio: true },
		});
		const list = await seen;
		const statuses = list
			.filter((e) => e.event === "job")
			.map((e) => (e.data as { status: string }).status);
		expect(statuses).toContain("running");
		expect(
			list.some(
				(e) =>
					e.event === "job" &&
					(e.data as { progress: number }).progress > 0 &&
					(e.data as { status: string }).status === "running",
			),
		).toBe(true);
		expect(
			list.some(
				(e) =>
					e.event === "committed" &&
					(e.data as { reason: string }).reason === "write_back",
			),
		).toBe(true);

		const saved = readDoc();
		const seg = saved.tracks[0].segments.find(
			(s: { id: string }) => s.id === "seg_a",
		);
		const mat = saved.assets.find((m: { id: string }) => m.id === seg.asset_id);
		expect(seg.kind).toBe("video");
		expect(mat.kind).toBe("video");
		expect(mat.source).toMatchObject({
			root: "project",
			path: "media/a.mkv",
			sha256: a.json.job.result.sha256,
		});
		expect(mat.provenance.job_id).toBe(a.json.job.id);
		// a placeholder without a name gives the asset the file's name, not its id (#1164)
		expect(mat.name).toBe("a.mkv");

		// same bytes under another path: metadata comes from the sha256 cache
		const b = await cli(daemon.dataDir, [
			"--project",
			project,
			"job",
			"media.probe",
			"--params",
			JSON.stringify({ placeholder_id: "asset_ph_b", path: "media/b.mkv" }),
			"--wait",
			"--json",
		]);
		expect(b.json.job.result.cached).toBe(true);
		expect(b.json.job.result.sha256).toBe(a.json.job.result.sha256);

		// undo the later edit: the filled asset stays (it was written into the past snapshots too)
		await cli(daemon.dataDir, ["--project", project, "undo"]);
		const undone = readDoc();
		expect(undone.tracks.map((t: { id: string }) => t.id)).not.toContain(
			"trk_after",
		);
		expect(
			undone.assets.some((m: { kind: string }) => m.kind === "placeholder"),
		).toBe(false);

		const bad = await cli(daemon.dataDir, [
			"--project",
			project,
			"job",
			"media.probe",
			"--params",
			JSON.stringify({ placeholder_id: "nope", path: "media/a.mkv" }),
			"--json",
		]);
		expect(bad.code).toBe(1);
		expect(bad.json.error.code).toBe("not_found");
		const outside = await cli(daemon.dataDir, [
			"--project",
			project,
			"job",
			"media.probe",
			"--params",
			JSON.stringify({ placeholder_id: "asset_ph_a", path: "../x" }),
			"--json",
		]);
		expect(outside.json.error.code).toBe("bad_params");
	});

	test("the port needs the per-start token: none or wrong -> 401, bearer or window session cookie -> ok; daemon.json is 0600", async () => {
		const info = join(daemon.dataDir, "daemon.json");
		expect(statSync(info).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(info, "utf8")).token).toMatch(
			/^[0-9a-f]{64}$/,
		);

		const none = await fetch(`${daemon.url}/api/projects`);
		expect(none.status).toBe(401);
		expect(
			((await none.json()) as { error: { code: string } }).error,
		).toMatchObject({
			code: "token_required",
			next_argv: ["bun", "apps/cli/main.ts", "web-url"],
		});
		const wrong = await fetch(`${daemon.url}/api/projects`, {
			headers: { authorization: `Bearer ${"0".repeat(64)}` },
		});
		expect(wrong.status).toBe(401);
		expect(
			((await wrong.json()) as { error: { code: string } }).error.code,
		).toBe("token_invalid");
		const health = await fetch(`${daemon.url}/health`);
		expect(health.status).toBe(401);
		const create = await fetch(`${daemon.url}/api/projects/open`, {
			method: "POST",
			body: JSON.stringify({ path: join(root, "stolen"), create: true }),
		});
		expect(create.status).toBe(401);
		expect(existsSync(join(root, "stolen"))).toBe(false);

		expect((await http("/api/projects")).status).toBe(200);

		// a browser window: CLI hands out the launch URL, which mints a window session cookie (never the token)
		const web = await cli(daemon.dataDir, ["web-url", "--json", "--no-start"]);
		// this start's launch key, never the token, and the same address on every call (#1611)
		expect(web.json.url).toMatch(
			new RegExp(`^${daemon.url}/launch\\?key=[0-9a-f]{64}$`),
		);
		expect(web.json.url).not.toContain(daemon.token);
		// local mode has no phone address (#1637, #1810)
		expect(web.json.public_url).toBeNull();
		const webAgain = await cli(daemon.dataDir, [
			"web-url",
			"--json",
			"--no-start",
		]);
		expect(webAgain.json.url).toBe(web.json.url);
		const launched = await fetch(web.json.url, { redirect: "manual" });
		expect(launched.status).toBe(303);
		expect(launched.headers.get("location")).toBe("/");
		// opened again (refresh, bookmark, a second tab): another window session, not 401
		const reopened = await fetch(web.json.url, { redirect: "manual" });
		expect(reopened.status).toBe(303);
		const reopenedCookie = (reopened.headers.get("set-cookie") ?? "").split(
			";",
		)[0];
		expect(reopenedCookie).not.toBe(
			(launched.headers.get("set-cookie") ?? "").split(";")[0],
		);
		const setCookie = launched.headers.get("set-cookie") ?? "";
		const name = `fishcut_session_${daemon.port}`;
		expect(setCookie.startsWith(`${name}=`)).toBe(true);
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Strict");
		expect(setCookie).toContain("Path=/");
		const first = (setCookie.split(";")[0] ?? "").slice(name.length + 1);
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(first).not.toBe(daemon.token);
		expect(setCookie).not.toContain(daemon.token);
		const get = (headers: Record<string, string>) =>
			fetch(`${daemon.url}/api/projects`, { headers }).then(async (r) => ({
				status: r.status,
				code: r.ok
					? null
					: ((await r.json()) as { error: { code: string } }).error.code,
			}));
		expect((await get({ cookie: `${name}=${first}` })).status).toBe(200);
		// the session id is no Bearer token, and the token is no session
		expect(await get({ authorization: `Bearer ${first}` })).toEqual({
			status: 401,
			code: "token_invalid",
		});
		expect(await get({ cookie: `${name}=${daemon.token}` })).toEqual({
			status: 401,
			code: "session_invalid",
		});
		expect(await get({ cookie: `fishcut_token=${daemon.token}` })).toEqual({
			status: 401,
			code: "token_required",
		});
		// a session cookie under another port's name does not count here
		expect(
			(await get({ cookie: `fishcut_session_${daemon.port + 1}=${first}` }))
				.status,
		).toBe(401);
		// launching twice makes two sessions, both valid
		const second = await windowSession();
		expect(second.value).not.toBe(first);
		expect((await get({ cookie: second.header })).status).toBe(200);
		expect((await get({ cookie: `${name}=${first}` })).status).toBe(200);
		expect((await get({ cookie: reopenedCookie ?? "" })).status).toBe(200);
		const key = new URL(String(web.json.url)).searchParams.get("key");
		for (const bad of [
			`token=${daemon.token}`,
			`key=${daemon.token}`,
			"key=nope",
			`nonce=${key}`,
		]) {
			const badLaunch = await fetch(`${daemon.url}/launch?${bad}`, {
				redirect: "manual",
			});
			expect(badLaunch.status).toBe(401);
			expect(badLaunch.headers.get("set-cookie")).toBeNull();
		}
		const launchOverPort = await http("/api/launch-url");
		expect(launchOverPort.status).toBe(403);
	});

	test("next_command quotes paths for the shell and next_argv carries them as they are", async () => {
		const odd = join(root, 'it\'s a $(touch pwned) `x` "dir"');
		const r = await cli(daemon.dataDir, ["--project", odd, "show", "--json"]);
		expect(r.json.error.code).toBe("project_not_found");
		expect(r.json.error.next_argv).toEqual([
			"bun",
			"apps/cli/main.ts",
			"create",
			odd,
		]);
		// the shell form, run through sh with printf in place of the CLI, gives back the same arguments and
		// runs nothing inside the path
		const shellForm = String(r.json.error.next_command).replace(
			/^bun apps\/cli\/main\.ts /,
			"printf '%s\\n' ",
		);
		const out = Bun.spawnSync(["/bin/sh", "-c", shellForm], {
			cwd: root,
		}).stdout.toString();
		expect(out).toBe(`create\n${odd}\n`);
		expect(existsSync(join(root, "pwned"))).toBe(false);
	});

	test("unknown project folders and commands answer with a code and the next command", async () => {
		const missing = await cli(daemon.dataDir, [
			"--project",
			join(root, "nowhere"),
			"show",
			"--json",
		]);
		expect(missing.code).toBe(1);
		expect(missing.json.error).toMatchObject({
			code: "project_not_found",
			next_command: `bun apps/cli/main.ts create ${join(root, "nowhere")}`,
		});
		const again = await cli(daemon.dataDir, ["create", project, "--json"]);
		expect(again.json.error.code).toBe("project_exists");
		const usage = await cli(daemon.dataDir, ["fly", "--json"]);
		expect(usage.json.error).toMatchObject({
			code: "usage",
			next_command: "bun apps/cli/main.ts --help",
		});
	});

	// covers(command): media-append-main
	test("an AI batch of segment.insert lines files up on the main track as one entry that one undo takes back", async () => {
		const placeholder = (id: string, forKind: string, at: number) => ({
			type: "segment.insert",
			params: {
				id: `seg_${id}`,
				at_us: at,
				duration_us: 1_000_000,
				asset: {
					id: `asset_${id}`,
					kind: "placeholder",
					props: { for_kind: forKind, label: "importing" },
					provenance: { provider: "import", recipe_hash: "d".repeat(64) },
				},
			},
		});
		const before = readDoc();
		const batch = JSON.stringify([
			placeholder("ins_a", "video", 10_000_000),
			placeholder("ins_b", "image", 11_000_000),
		]);
		const dry = await cli(daemon.dataDir, [
			"--project",
			project,
			"apply",
			batch,
			"--dry-run",
			"--json",
		]);
		expect(dry.code).toBe(0);
		expect(readDoc()).toEqual(before);
		const r = await cli(daemon.dataDir, [
			"--project",
			project,
			"apply",
			batch,
			"--json",
		]);
		expect(r.code).toBe(0);
		expect(r.json.changed_ids).toEqual(
			expect.arrayContaining(["seg_ins_a", "seg_ins_b"]),
		);
		const main = readDoc().tracks.find(
			(t: { main?: unknown }) => t.main !== undefined,
		);
		expect(
			main.segments.map((s: { id: string; at_us: number }) => [s.id, s.at_us]),
		).toEqual(
			expect.arrayContaining([
				["seg_ins_a", expect.any(Number)],
				["seg_ins_b", expect.any(Number)],
			]),
		);
		const at = (id: string) =>
			main.segments.find((s: { id: string }) => s.id === id).at_us;
		expect(at("seg_ins_b")).toBe(at("seg_ins_a") + 1_000_000);
		const undo = await cli(daemon.dataDir, [
			"--project",
			project,
			"undo",
			"--json",
		]);
		expect(undo.code).toBe(0);
		expect(undo.json.undone).toHaveLength(1);
		expect(readDoc()).toEqual(before);
	});

	// covers(command): segment-delete
	test("an AI batch on a magnet main track: the pulled segment, the overlay that follows and the emptied track are one entry; one undo brings the hash back", async () => {
		const ph = (id: string, at: number) => ({
			type: "segment.add",
			params: {
				track_id: "trk_mag",
				id,
				at_us: at,
				duration_us: 1_000_000,
				asset: {
					id: `asset_${id}`,
					kind: "placeholder",
					props: { for_kind: "video", label: "importing" },
					provenance: { provider: "import", recipe_hash: "e".repeat(64) },
				},
			},
		});
		const text = (track: string, id: string, at: number) => [
			{ type: "track.add", params: { id: track, type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: track,
					id,
					at_us: at,
					duration_us: 300_000,
					asset: { kind: "text", props: { text: id } },
				},
			},
		];
		const apply = (commands: unknown) =>
			cli(daemon.dataDir, [
				"--project",
				project,
				"apply",
				JSON.stringify(commands),
				"--json",
			]);
		const setup = await apply([
			{ type: "track.add", params: { id: "trk_mag", type: "visual" } },
			ph("seg_m1", 0),
			ph("seg_m2", 1_000_000),
			{ type: "track.set_main", params: { track_id: "trk_mag" } },
			...text("trk_ov", "seg_ov", 1_500_000),
			...text("trk_lone", "seg_lone", 5_000_000),
		]);
		expect(setup.code).toBe(0);
		const before = hashDocument(readDoc());
		const r = await apply([
			{ type: "segment.delete", params: { segment_id: "seg_m1" } },
			{ type: "segment.delete", params: { segment_id: "seg_lone" } },
		]);
		expect(r.code).toBe(0);
		expect(r.json.changed_ids).toEqual(
			expect.arrayContaining(["seg_m1", "seg_m2", "seg_ov", "trk_lone"]),
		);
		const doc = readDoc();
		type T = { id: string; segments: { id: string; at_us: number }[] };
		const at = (id: string) =>
			(doc.tracks as T[]).flatMap((t) => t.segments).find((s) => s.id === id)
				?.at_us;
		expect(at("seg_m2")).toBe(0);
		expect(at("seg_ov")).toBe(500_000);
		expect((doc.tracks as T[]).some((t) => t.id === "trk_lone")).toBe(false);
		const undo = await cli(daemon.dataDir, [
			"--project",
			project,
			"undo",
			"--json",
		]);
		expect(undo.json.undone).toHaveLength(1);
		expect(hashDocument(readDoc())).toBe(before);
		// leave the document as the test found it
		await cli(daemon.dataDir, ["--project", project, "undo", "--json"]);
	});

	// covers(command): media-bin-add, media-bin-delete
	test("the AI's media bin: asset.add alone leaves the timeline, segment.insert {asset_id} places it, asset.delete refuses a used asset and removes an unused one (#1094)", async () => {
		const apply = (commands: unknown[], extra: string[] = []) =>
			cli(daemon.dataDir, [
				"--project",
				project,
				"apply",
				JSON.stringify(commands),
				...extra,
				"--json",
			]);
		const before = readDoc();
		const added = await apply([
			{
				type: "asset.add",
				params: {
					id: "asset_bin_cli",
					kind: "video",
					name: "bin-cli.mp4",
					source: {
						root: "project",
						path: "media/bin-cli.mp4",
						sha256: "e".repeat(64),
					},
					props: { duration_us: 2_000_000, width: 320, height: 240 },
				},
			},
		]);
		expect(added.code).toBe(0);
		const afterAdd = readDoc();
		expect(afterAdd.tracks).toEqual(before.tracks);
		expect(
			afterAdd.assets.some((a: { id: string }) => a.id === "asset_bin_cli"),
		).toBe(true);
		const placed = await apply([
			{
				type: "segment.insert",
				params: {
					id: "seg_bin_cli",
					asset_id: "asset_bin_cli",
					to: "main",
					at_us: 30_000_000,
				},
			},
		]);
		expect(placed.code).toBe(0);
		const refused = await apply([
			{ type: "asset.delete", params: { asset_id: "asset_bin_cli" } },
		]);
		expect(refused.code).not.toBe(0);
		expect(JSON.stringify(refused.json)).toContain("conflict");
		const cut = await apply([
			{ type: "segment.delete", params: { segment_id: "seg_bin_cli" } },
		]);
		expect(cut.code).toBe(0);
		// the segment is gone, the asset stays in the list until asset.delete
		expect(
			readDoc().assets.some((a: { id: string }) => a.id === "asset_bin_cli"),
		).toBe(true);
		const removed = await apply([
			{ type: "asset.delete", params: { asset_id: "asset_bin_cli" } },
		]);
		expect(removed.code).toBe(0);
		expect(
			readDoc().assets.some((a: { id: string }) => a.id === "asset_bin_cli"),
		).toBe(false);
	});
});

describe("auto-start", () => {
	test("two CLIs started at once against a fresh data folder start one daemon, and `stop` stops it", async () => {
		const dir = tempDir("fc-auto.");
		const data = join(dir, "data");
		try {
			const [a, b] = await Promise.all([
				cli(data, ["health", "--json"]),
				cli(data, ["health", "--json"]),
			]);
			expect(a.code).toBe(0);
			expect(b.code).toBe(0);
			expect(a.json.pid).toBe(b.json.pid);
			expect(a.json.build_id).toBe(b.json.build_id);
			expect([a.json.started, b.json.started].filter(Boolean)).toHaveLength(1);
			const ps = Bun.spawnSync([
				"ps",
				"-A",
				"-o",
				"pid=,command=",
			]).stdout.toString();
			const daemons = ps
				.split("\n")
				.filter((l) => l.includes("apps/server/main.ts") && l.includes(data));
			expect(daemons).toHaveLength(1);
			expect(statSync(join(data, "daemon.sock")).mode & 0o777).toBe(0o600);

			const stop = await cli(data, ["stop", "--json"]);
			expect(stop.json).toMatchObject({
				ok: true,
				stopped: true,
				pid: a.json.pid,
			});
			const deadline = Date.now() + 5000;
			let alive = true;
			while (alive && Date.now() < deadline) {
				try {
					process.kill(a.json.pid, 0);
					await Bun.sleep(50);
				} catch {
					alive = false;
				}
			}
			expect(alive).toBe(false);
			const off = await cli(data, ["health", "--json", "--no-start"]);
			expect(off.code).toBe(1);
			expect(off.json.error).toMatchObject({
				code: "daemon_unavailable",
				retryable: true,
			});
		} finally {
			await cli(data, ["stop"]);
			cleanup(dir);
		}
	}, 30_000);
});
