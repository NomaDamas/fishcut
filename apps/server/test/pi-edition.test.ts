// 새 판 from a conversation (#2725): the real CLI and daemon, only the model is absent. Every video, post and draft is
// invented. The conversation that goes on in the new project is pi-edition.e2e.test.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CAPCUT_DRAFTS_FOLDER } from "@fishcut/core/capcut/draft-production";
import { PublishingStore } from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import {
	oneNewProject,
	productionCliHelp,
	productionCliLimits,
	runProductionCli,
	runWorkspaceCli,
	workspaceCliHelp,
} from "../src/pi-production-cli.ts";
import { fishcutPiTools } from "../src/pi-tools.ts";
import type { Project } from "../src/project.ts";
import { draftChangedSince } from "../src/project-versions.ts";
import { unpostedEdition } from "../src/publishing/publishing.ts";

type Answer = {
	ok: boolean;
	code?: string;
	message: string;
	project_id?: string;
	name?: string;
	continue_in_project?: string;
};

const root = realpathSync(mkdtempSync("/tmp/fc-pi-edition-"));
const projects = join(root, "projects");
let daemon: Daemon;
let store: PublishingStore;

beforeAll(() => {
	daemon = Daemon.launch({
		dataDir: join(root, "data"),
		socket: join(root, "s"),
		projectsRoot: projects,
		channelSync: { auto: false },
		gitSha: "fixture",
	});
	store = new PublishingStore(join(root, "data", "publishing"));
	store.saveChannel({
		id: "ch_sample",
		platform: "instagram",
		name: "sample channel",
		createdAt: new Date().toISOString(),
	});
});
afterAll(() => {
	daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

function apply(project: Project, commands: object[]): void {
	const result = project.apply({
		actor: "system",
		label: "setup",
		commands: commands as never,
	});
	if (!result.ok) throw new Error(JSON.stringify(result));
}

/** A project with title 조각, or an empty one. */
function video(folder: string, name: string, pieces = true): Project {
	const { project } = daemon.projects.open(join(projects, folder), {
		create: true,
		name,
	});
	if (pieces)
		apply(project, [
			{ type: "frame.apply", params: { frame: "letterbox" } },
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "첫 줄" },
						{ id: "l2", text: "둘째 줄" },
					],
				},
			},
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["첫 줄", "둘째 줄"],
				},
			},
		]);
	project.savePending();
	return project;
}

/** A publish record of the folder `project`; its post is `instagram:<key>`. */
function publish(
	project: string,
	key: string,
	status: "complete" | "failed" = "complete",
	channelId = "ch_sample",
): string {
	const at = new Date(Date.now() - 86_400_000).toISOString();
	store.saveRecord({
		id: `record-${key}`,
		project,
		channelId,
		platform: "instagram",
		filename: "x.mp4",
		sha256: key,
		bytes: 1,
		title: `words of ${key}`,
		privacy: "public",
		postId: key,
		url: `https://www.instagram.com/reel/${key}/`,
		status,
		approval: "a",
		createdAt: at,
	});
	return `instagram:${key}`;
}

/** A CapCut draft that the project is linked to; returns its timeline file. */
function linkedDraft(project: Project, name: string): string {
	const draft = join(root, "capcut", CAPCUT_DRAFTS_FOLDER, name);
	mkdirSync(draft, { recursive: true });
	const timeline = join(draft, "draft_info.json");
	writeFileSync(timeline, "{}");
	apply(project, [
		{
			type: "draft.link",
			params: {
				path: draft,
				name,
				linked_at: new Date().toISOString(),
				sounds: [],
			},
		},
	]);
	project.savePending();
	return timeline;
}

/** Sets the draft's time to `seconds` after the document was saved. */
function changedAfterSave(project: Project, timeline: string, seconds: number) {
	const at = new Date(statSync(project.documentPath).mtimeMs + seconds * 1000);
	utimesSync(timeline, at, at);
}

/** Every file of a project folder with its bytes and time, but what the daemon that has it open writes. */
function snapshot(dir: string, at = ""): string[] {
	return readdirSync(join(dir, at), { withFileTypes: true })
		.sort((a, b) => a.name.localeCompare(b.name))
		.flatMap((entry) => {
			const path = at ? `${at}/${entry.name}` : entry.name;
			if (entry.name === ".fishcut") return [];
			if (entry.isDirectory()) return snapshot(dir, path);
			const full = join(dir, path);
			return [
				`${path} ${statSync(full).mtimeMs} ${readFileSync(full, "base64")}`,
			];
		});
}

const open = () => daemon.projects.list().length;
const folders = () => readdirSync(projects).sort();
const listed = (dir: string) =>
	daemon.projects.list().some((p) => p.dir === dir);
/** What the next daemon reads: the open projects, and what the person took off the list. */
const kept = () => {
	const file = join(root, "data", "open-projects.json");
	const list = JSON.parse(readFileSync(file, "utf8")) as {
		projects: { path: string }[];
		removed: string[];
	};
	return { open: list.projects.map((p) => p.path), removed: list.removed };
};

/** `fishcut_cli` of a video's conversation on this computer. */
const own = async (
	source: Project,
	argv: readonly string[],
	made: (id: string) => void = () => {},
) =>
	(await runProductionCli(
		source,
		daemon.socketPath,
		argv,
		undefined,
		undefined,
		undefined,
		true,
		() => true,
		oneNewProject(made),
	)) as Answer;

/** `fishcut_cli` of the start window's conversation: each call of one `turn` shares its one new project. */
const startWindow =
	(turn = oneNewProject()) =>
	async (...argv: string[]) =>
		(await runWorkspaceCli(daemon.socketPath, argv, undefined, turn)) as Answer;
const byPost = (post: string, ...more: string[]) =>
	startWindow()("create", "--edition", "--post", post, ...more);

/** What `project_inspect` of the project's conversation answers. */
async function inspect(project: Project): Promise<object> {
	// the daemon hands the tools the same question (agent-routes.ts)
	const tool = fishcutPiTools(
		project,
		undefined,
		undefined,
		undefined,
		undefined,
		false,
		undefined,
		undefined,
		undefined,
		() => unpostedEdition(store, project.dir),
	).find((t) => t.name === "project_inspect");
	const answer = await tool?.execute("call", {}, undefined, undefined, {
		sessionManager: undefined,
	} as never);
	return answer?.details as object;
}

test("a video's own conversation makes its 새 판, which the request goes on in, and changes nothing on the video it stays on", async () => {
	const source = video("own", "Own video");
	const before = snapshot(source.dir);
	const count = open();
	const made: string[] = [];

	const answer = await own(source, ["create", "--edition"], (id) =>
		made.push(id),
	);

	expect(answer).toMatchObject({ ok: true, name: "Own video 새 판" });
	expect(answer.continue_in_project).toBe(String(answer.project_id));
	expect(answer.message).toContain("its tools still edit this video");
	expect(answer.message).toContain("make none of the requested changes here");
	// an approval the carried work waits for is not shown on this video's conversation (#2778)
	expect(answer.message).toContain("waits, in the new edition's conversation");
	expect(JSON.stringify(answer)).not.toContain(root);
	expect(made).toEqual([String(answer.project_id)]);
	expect(open()).toBe(count + 1);
	const edition = daemon.projects.get(String(answer.project_id));
	expect(edition.doc.derived_from?.document_id).toBe(source.doc.id);
	expect(snapshot(source.dir)).toEqual(before);
	// the new project's conversation is told it is a new edition, so that it makes none of it before it is posted
	expect(await inspect(edition)).toMatchObject({ new_edition: true });
	expect(await inspect(source)).not.toHaveProperty("new_edition");
}, 30_000);

test("another video, a path, a folder, two kinds at once or another device are refused and nothing is made", async () => {
	const source = video("refusals", "Refusals video");
	const other = video("refusals-other", "Other video");
	const post = publish(other.dir, "refusals");
	const before = folders();
	const count = open();
	const refusals: [string[], string][] = [
		[["create", "--edition", "--post", post], "edition_source"],
		[["create", "--edition", "--from", other.dir], "edition_source"],
		[["create", join(root, "somewhere"), "--edition"], "edition_source"],
		[["create", "--edition", "--lang", "en"], "create_kind"],
		[["create", "--lang", "en", "--without-draft-changes"], "create_kind"],
		[["create", "--edition=yes"], "production_cli_error"],
		[["create", "--edition", "--edition"], "production_cli_error"],
	];
	for (const [argv, code] of refusals)
		expect(await own(source, argv)).toMatchObject({ ok: false, code });
	// not on this computer: a device's conversation, the remote address
	expect(
		await runProductionCli(source, daemon.socketPath, ["create", "--edition"]),
	).toMatchObject({ ok: false, code: "new_project_not_available_here" });
	// the start window names the video by a post and only so, and makes no language version
	for (const argv of [
		["create", "--edition"],
		["create", "--edition", "--from", other.dir],
		["create", "--edition", "--post", post, "--from", other.dir],
		["create", "--edition", "--post", post, join(root, "somewhere")],
		["create", "--edition", "--post", post, "--lang", "en"],
	])
		expect((await startWindow()(...argv)).ok).toBe(false);
	expect(await startWindow()("create", "--lang", "en")).toMatchObject({
		code: "project_required",
	});
	expect(folders()).toEqual(before);
	expect(open()).toBe(count);
}, 30_000);

test("each conversation is told how to make one, and only on this computer", () => {
	expect(workspaceCliHelp()).toContain("create --edition --post <post>");
	expect(workspaceCliHelp()).toContain("not project_create");
	expect(productionCliHelp(true)).toContain("create --edition [--name <name>]");
	expect(productionCliHelp(true)).toContain("make one instead of changing");
	expect(productionCliHelp(false)).not.toContain("--edition");
	// an 분석 프로젝트's conversation makes a 언어판 as before and is not told of a 새 판 (#2778)
	const analysed = productionCliHelp(true, false);
	expect(analysed).toContain("create [--lang VALUE] [--name VALUE]");
	expect(analysed).not.toContain("--edition");
	expect(analysed).not.toContain("--without-draft-changes");
});

test("the start window makes it of the project a post was published from, one a turn, and goes on in it", async () => {
	const source = video("posted", "Posted video");
	publish(source.dir, "posted");
	const before = snapshot(source.dir);
	const count = open();
	const made: string[] = [];
	const call = startWindow(oneNewProject((id) => made.push(id)));

	// a refusal made nothing, so the turn still has its one
	expect(
		await call("create", "--edition", "--post", "instagram:no-such"),
	).toMatchObject({ ok: false, code: "no_post" });
	// the post by its address, as the person would paste it
	const answer = await call(
		"create",
		"--edition",
		"--post",
		"https://instagram.com/reel/posted/",
		"--name",
		"Second cut",
	);
	expect(answer).toMatchObject({ ok: true, name: "Second cut" });
	expect(answer.continue_in_project).toBe(String(answer.project_id));
	expect(made).toEqual([String(answer.project_id)]);
	expect(JSON.stringify(answer)).not.toContain(root);
	expect(
		await call("create", "--edition", "--post", "instagram:posted"),
	).toMatchObject({ ok: false, code: "already_attempted" });
	expect(open()).toBe(count + 1);
	expect(
		daemon.projects.get(String(answer.project_id)).doc.derived_from,
	).toMatchObject({ document_id: source.doc.id, path: source.dir });
	expect(snapshot(source.dir)).toEqual(before);
}, 30_000);

// what the person took off the list (목록에서 빼기) does not come back because a 새 판 was made of it
test("a post of a project that is not open opens it for the copy only, and leaves the list as it was", async () => {
	const source = video("closed", "Closed video");
	const post = publish(source.dir, "closed");
	daemon.projects.close(source.id);
	const empty = video("closed-empty", "Closed empty", false);
	const emptyPost = publish(empty.dir, "closedempty");
	daemon.projects.close(empty.id);
	expect(kept().removed).toEqual(
		expect.arrayContaining([source.dir, empty.dir]),
	);
	const before = snapshot(source.dir);

	expect(await byPost(post)).toMatchObject({
		ok: true,
		name: "Closed video 새 판",
	});
	expect(await byPost(emptyPost)).toMatchObject({ code: "edition_empty" });

	for (const dir of [source.dir, empty.dir]) {
		expect(listed(dir)).toBe(false);
		expect(kept().open).not.toContain(dir);
		expect(kept().removed).toContain(dir);
	}
	expect(snapshot(source.dir)).toEqual(before);
}, 30_000);

test("a lent project that something else opened in the meantime stays open, as an open one does", async () => {
	const source = video("lent", "Lent video");
	await daemon.projects.lend(source.dir, async () => {});
	expect(listed(source.dir)).toBe(true);

	daemon.projects.close(source.id);
	await daemon.projects.lend(source.dir, async () => {
		daemon.projects.open(source.dir);
	});
	expect(listed(source.dir)).toBe(true);
	expect(kept().removed).not.toContain(source.dir);

	daemon.projects.close(source.id);
	await expect(
		daemon.projects.lend(source.dir, async () => {
			throw new Error("the work failed");
		}),
	).rejects.toThrow("the work failed");
	expect(listed(source.dir)).toBe(false);
	expect(kept().removed).toContain(source.dir);
}, 30_000);

// the source is in no list while it is copied, and its name is taken all the same (#2778)
test("a 새 판 of a closed 새 판 does not take its name", async () => {
	const first = video("twice", "Twice video");
	const made = daemon.projects.get(
		String((await own(first, ["create", "--edition"])).project_id),
	);
	const post = publish(made.dir, "twice");
	daemon.projects.close(made.id);
	expect(await byPost(post)).toMatchObject({
		ok: true,
		name: "Twice video 새 판 2",
	});
}, 30_000);

test("a post that leads to no video to copy says why, and names no folder", async () => {
	const outside = publish("", "outside");
	const gone = video("a gone video", "Gone video");
	const gonePost = publish(gone.dir, "gone");
	daemon.projects.close(gone.id);
	rmSync(gone.dir, { recursive: true });
	const emptyPost = publish(video("empty", "Empty", false).dir, "empty");
	const drafted = video("draft only", "Draft only", false);
	linkedDraft(drafted, "only the draft");
	const draftPost = publish(drafted.dir, "draftonly");
	const made = await fetch("http://localhost/api/projects", {
		unix: daemon.socketPath,
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			analysis: { url: "https://www.youtube.com/shorts/AAAAAAAAAAA" },
		}),
	});
	const analysis = (await made.json()) as { project: { path: string } };
	const analysisPost = publish(analysis.project.path, "analysis");
	const before = folders();
	const count = open();

	// the analysis project's own conversation as well
	const analysisProject = daemon.projects
		.list()
		.find((p) => p.dir === analysis.project.path) as Project;
	const help = await runProductionCli(
		analysisProject,
		daemon.socketPath,
		["create", "--help"],
		undefined,
		undefined,
		undefined,
		true,
		() => false,
	);
	expect(help).toMatchObject({
		help: "Usage: create [--lang VALUE] [--name VALUE]",
	});
	expect(await own(analysisProject, ["create", "--edition"])).toMatchObject({
		ok: false,
		code: "edition_of_analysis",
	});

	for (const [post, code] of [
		[outside, "edition_post_without_project"],
		[gonePost, "edition_source_missing"],
		[emptyPost, "edition_empty"],
		[draftPost, "edition_content_in_capcut"],
		[analysisPost, "edition_of_analysis"],
	] as const) {
		const answer = await byPost(post);
		expect(answer).toMatchObject({ ok: false, code });
		// fixed words: the daemon's own name the folder, and one with a space would get past the path filter
		expect(JSON.stringify(answer)).not.toContain(root);
		expect(JSON.stringify(answer)).not.toContain("gone video");
		expect(answer.message.length).toBeGreaterThan(40);
		if (code === "edition_content_in_capcut")
			expect(answer.message).toContain("duplicate the draft in CapCut");
	}
	expect(folders()).toEqual(before);
	expect(open()).toBe(count);
}, 30_000);

test("a linked draft changed after the last save stops it until the person says to make it all the same", async () => {
	const source = video("drafted", "Drafted video");
	const timeline = linkedDraft(source, "drafted cut");
	const post = publish(source.dir, "drafted");
	changedAfterSave(source, timeline, 60);
	const count = open();

	for (const answer of [
		await byPost(post),
		await own(source, ["create", "--edition"]),
	]) {
		expect(answer).toMatchObject({ ok: false, code: "edition_draft_newer" });
		expect(answer.message).toContain("--without-draft-changes");
	}
	expect(open()).toBe(count);
	// of several linked drafts the newest counts, in whatever order they were linked
	const older = linkedDraft(source, "older cut");
	changedAfterSave(source, older, -60);
	changedAfterSave(source, timeline, 60);
	expect(draftChangedSince(source)).toBe("drafted cut");
	changedAfterSave(source, older, 120);
	expect(draftChangedSince(source)).toBe("older cut");
	rmSync(older);

	expect(await byPost(post, "--without-draft-changes")).toMatchObject({
		ok: true,
		name: "Drafted video 새 판",
	});
	expect(
		await own(source, ["create", "--edition", "--without-draft-changes"]),
	).toMatchObject({ ok: true, name: "Drafted video 새 판 2" });
	// a draft older than the document holds nothing the document lacks
	changedAfterSave(source, timeline, -60);
	expect(await byPost(post)).toMatchObject({ ok: true });
	// a draft that cannot be read does not stop it
	rmSync(timeline);
	expect(await byPost(post)).toMatchObject({ ok: true });
}, 60_000);

test("a call that runs out of time is not a failed creation: it answers pending and the turn makes no second", async () => {
	const source = video("slow", "Slow video");
	const post = publish(source.dir, "slow");
	const limit = productionCliLimits.languageVersionMs;
	productionCliLimits.languageVersionMs = 1;
	const call = startWindow();
	try {
		for (const answer of [
			await own(source, ["create", "--edition"]),
			await call("create", "--edition", "--post", post),
		]) {
			expect(answer).toMatchObject({ ok: false, code: "edition_pending" });
			expect(answer.message).toContain("Do not call create again");
		}
		expect(await call("create", "--edition", "--post", post)).toMatchObject({
			code: "already_attempted",
		});
	} finally {
		productionCliLimits.languageVersionMs = limit;
	}
}, 30_000);

// the route names a video by what was published, so it is this computer's like every route that makes a project
test("only this computer asks for a 새 판 by a post", async () => {
	const source = video("far", "Far video");
	const made = publish(source.dir, "far");
	let post = made;
	const launched = await fetch(daemon.launchUrl, { redirect: "manual" });
	const headers = {
		cookie: launched.headers.get("set-cookie")?.split(";")[0] ?? "",
		origin: daemon.url,
		"content-type": "application/json",
	};
	const ask = async (more: Record<string, string>) => {
		const res = await fetch(`${daemon.url}/api/projects/edition`, {
			method: "POST",
			headers: { ...headers, ...more },
			body: JSON.stringify({ post }),
		});
		return { status: res.status, body: await res.json() };
	};
	const count = open();
	// a proxy on the loopback address: neither remote by its host nor this computer
	expect(await ask({ "x-forwarded-for": "100.64.0.2" })).toMatchObject({
		status: 403,
		body: { error: { code: "remote_route_forbidden" } },
	});
	expect(open()).toBe(count);
	// `edition` is not read as a project id: the post is looked up
	post = "instagram:no-such";
	expect(await ask({})).toMatchObject({
		status: 404,
		body: { error: { code: "no_post" } },
	});
	post = made;
	// the window on this computer
	expect(await ask({})).toMatchObject({ status: 200, body: { ok: true } });
	expect(open()).toBe(count + 1);
}, 30_000);

// `derived_from` does not tell it: an imported project can hold one, and a posted 새 판 still does (#2778)
test("a 새 판 counts as not posted until a publish of it has ended, on a disconnected channel too", async () => {
	const source = video("unposted", "Unposted video");
	const edition = async () =>
		daemon.projects.get(
			String((await own(source, ["create", "--edition"])).project_id),
		);
	const told = async (project: Project) =>
		"new_edition" in (await inspect(project));

	const posted = await edition();
	expect(await told(posted)).toBe(true);
	// a send that did not end published nothing
	publish(posted.dir, "unsent", "failed");
	expect(await told(posted)).toBe(true);
	publish(posted.dir, "sent");
	expect(await told(posted)).toBe(false);

	// a disconnect moves the channel's records away; they still say the video was published
	const kept = await edition();
	const channel = {
		id: "ch_gone",
		platform: "instagram" as const,
		name: "gone channel",
		account: { id: "account-gone", title: "gone" },
		createdAt: new Date().toISOString(),
	};
	store.saveChannel(channel);
	publish(kept.dir, "keptaway", "complete", channel.id);
	store.preserveChannelData(channel);
	expect(store.records().map((r) => r.project)).not.toContain(kept.dir);
	expect(await told(kept)).toBe(false);

	// a project that only says where it came from is not one
	const unrecorded = await edition();
	store.update((state) => {
		const { [unrecorded.dir]: _dropped, ...editions } = state.editions ?? {};
		return { ...state, editions };
	});
	expect(unrecorded.doc.derived_from).toBeDefined();
	expect(await told(unrecorded)).toBe(false);

	// a record that cannot be read may be the one that says it was published, a kept one too
	const unsure = await edition();
	for (const folder of ["records", "preserved"]) {
		const broken = join(root, "data", "publishing", folder, "broken.json");
		writeFileSync(broken, "{");
		try {
			expect(await told(unsure)).toBe(false);
		} finally {
			rmSync(broken);
		}
	}
	expect(await told(unsure)).toBe(true);
}, 30_000);
