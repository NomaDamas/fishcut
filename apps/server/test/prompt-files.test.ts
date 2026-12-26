// The photos and videos of a request that has no project yet (#2718): an allowed phone gives them to the conversation, they
// wait in the data folder, and they are assets of the project that conversation makes, under the IDs they were given.
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type {
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { withRequestFiles } from "@fishcut/core/agent";
import { Daemon } from "../src/daemon.ts";
import { apiError } from "../src/errors.ts";
import { PiAgentHost } from "../src/pi-agent.ts";
import { Project } from "../src/project.ts";
import {
	dropOldPromptFiles,
	PROMPT_FILES_WAITING_MAX,
	type PromptFile,
} from "../src/prompt-files.ts";

const CLIP = readFileSync(
	resolve(
		import.meta.dir,
		"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
	),
);
// a 1x1 PNG
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
	"base64",
);
/** A picture the editor reads and a phone's upload does not take: a 1x1 BMP. */
const BMP = Buffer.from(
	"Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAATCwAAEwsAAAAAAAAAAAAA////AA==",
	"base64",
);
const ORIGIN = "https://fishcut.example.ts.net";
// Synthetic values only: no real login or device appears in this repository.
const OWNER = "owner@example.com";
const DEVICE = { id: "nPhoneTest1CNTRL", name: "test-phone", login: OWNER };
const DAY = 24 * 60 * 60 * 1000;

const root = realpathSync(mkdtempSync("/tmp/fc-files."));
const dataDir = join(root, "data");
const store = join(dataDir, "prompt-files");
let daemon: Daemon;
let conversation = "";
let tools: readonly ToolDefinition[] = [];
const restores: (() => void)[] = [];

interface Answer {
	error?: { code: string };
	attachment?: { asset_id: string; name: string; kind: string };
}
const send = async (
	name: string,
	bytes: BodyInit,
	{
		query = `conversation=${conversation}&name=${encodeURIComponent(name)}`,
		type = "application/octet-stream",
		proof = true,
	} = {},
) => {
	const res = await fetch(
		`${daemon.url}/api/agent/workspace/attachments?${query}`,
		{
			method: "POST",
			headers: {
				host: new URL(ORIGIN).host,
				origin: ORIGIN,
				"content-type": type,
				...(proof
					? {
							"tailscale-user-login": OWNER,
							"x-forwarded-for": "100.64.0.11",
						}
					: {}),
			},
			body: bytes,
		},
	);
	const body = (await res.json()) as Answer;
	return { status: res.status, code: body.error?.code, ...body.attachment };
};
/** What a conversation's folder holds. */
const held = (id = conversation) =>
	existsSync(join(store, id)) ? readdirSync(join(store, id)).sort() : [];
/** A conversation that nobody began, or that is gone. */
const NOWHERE = "00000000-0000-4000-8000-000000000000";
/** Conversations that cannot be read now. */
const unreadable = new Set<string>();
/** What the phone has said in each conversation, before the message that is on its way. */
const said = new Map<string, { role: "user"; text: string }[]>();
/** A message of the phone, naming these files: Pi itself is not under test, only the tools its turn gets. */
async function ask(
	files: Awaited<ReturnType<typeof send>>[] = [],
	id = conversation,
) {
	const text = withRequestFiles(
		"이 사진으로 영상을 만들어 줘",
		files.map(({ name = "", asset_id = "" }) => ({ name, asset_id })),
	);
	const res = await fetch(
		`${daemon.url}/api/agent/workspace/prompt?conversation=${id}`,
		{
			method: "POST",
			headers: {
				host: new URL(ORIGIN).host,
				origin: ORIGIN,
				"content-type": "application/json",
				"tailscale-user-login": OWNER,
				"x-forwarded-for": "100.64.0.11",
			},
			body: JSON.stringify({ text }),
		},
	);
	expect(res.status).toBe(200);
	const turn = tools;
	said.set(id, [...(said.get(id) ?? []), { role: "user", text }]);
	return turn;
}
const make = async (turn: readonly ToolDefinition[]) =>
	(
		await turn
			.find((t) => t.name === "project_create")
			?.execute("probe", {}, undefined, undefined, {} as ExtensionToolContext)
	)?.details as {
		project_id: string;
		attachments?: { asset_id: string; name: string; kind: string }[];
		attachments_failed?: string[];
	};

beforeAll(() => {
	const web = join(root, "web");
	mkdirSync(web);
	writeFileSync(join(web, "index.html"), "<!doctype html>");
	daemon = new Daemon({
		dataDir,
		socket: join(root, "d.sock"),
		webDir: web,
		publicUrl: ORIGIN,
		projectsRoot: join(root, "projects"),
		gitSha: "test",
		channelSync: { auto: false },
		tailnet: { owner: async () => OWNER, whois: async () => DEVICE },
	});
	daemon.start();
	const answer = (messages: unknown[]) => ({
		messages,
		running: true,
		models: [],
		model: null,
	});
	const fake = (name: "prompt" | "state", value: unknown) => {
		const spy = spyOn(PiAgentHost.prototype, name);
		(
			spy as unknown as { mockImplementation(f: unknown): void }
		).mockImplementation(value);
		restores.push(() => spy.mockRestore());
	};
	fake(
		"prompt",
		async (_id: string, _input: unknown, given: ToolDefinition[]) => {
			tools = given;
			return answer([]);
		},
	);
	fake("state", async (_id: string, talk: string) => {
		if (talk === NOWHERE || unreadable.has(talk))
			throw apiError(404, "pi_conversation_not_found", "");
		return answer(said.get(talk) ?? []);
	});
});
beforeEach(() => {
	conversation = crypto.randomUUID();
});
afterAll(async () => {
	for (const restore of restores) restore();
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

test("a photo and a video wait under their conversation, and no project knows of them", async () => {
	const photo = await send("창가.png", PNG);
	expect(photo).toMatchObject({ status: 200, name: "창가.png", kind: "image" });
	const video = await send("walk.mp4", CLIP);
	expect(video).toMatchObject({ status: 200, name: "walk.mp4", kind: "video" });
	const ids = [photo.asset_id ?? "", video.asset_id ?? ""];
	expect(held()).toEqual(ids.flatMap((id) => [id, `${id}.json`]).sort());
	expect(readFileSync(join(store, conversation, ids[0] ?? ""))).toEqual(PNG);
	expect(daemon.projects.list()).toEqual([]);
	// the answer to the first was lost: the phone sends it again and gets the same asset
	expect((await send("창가.png", PNG)).asset_id).toBe(ids[0]);
	expect(held()).toHaveLength(4);
});

test("only a phone the Mac allowed, for a conversation it names, and only a photo or a video", async () => {
	expect(await send("a.png", PNG, { proof: false })).toMatchObject({
		status: 403,
		code: "remote_route_forbidden",
	});
	const name = "name=a.png";
	for (const query of [
		name,
		`conversation=default&${name}`,
		`conversation=..%2F..%2Fescape&${name}`,
		`conversation=${conversation}`,
		`conversation=${conversation}&${name}&path=%2Fetc%2Fpasswd`,
		`conversation=${conversation}&name=..%2Foutside.png`,
	])
		expect({ query, ...(await send("", PNG, { query })) }).toMatchObject({
			query,
			status: 400,
		});
	expect(await send("a.png", PNG, { type: "image/png" })).toMatchObject({
		status: 400,
	});
	for (const [file, bytes] of [
		["sound.wav", PNG],
		["playlist.png", "#EXTM3U"],
		["note.txt", "text"],
		["really-a-bmp.png", BMP],
	] as const)
		expect({ file, ...(await send(file, bytes)) }).toMatchObject({
			file,
			status: 415,
			code: "unsupported_media",
		});
	expect(await send("empty.png", "")).toMatchObject({ status: 400 });
	// what was refused left nothing behind
	expect(held()).toEqual([]);
	expect(existsSync(join(dataDir, "escape"))).toBe(false);
});

test("a phone the Mac turns off in the middle of a file is stopped there and leaves nothing", async () => {
	const started = Promise.withResolvers<void>();
	const off = Promise.withResolvers<void>();
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(CLIP.subarray(0, 1000));
			started.resolve();
			await off.promise;
			// the next piece, and no end: a daemon that would hear the file out never answers
			controller.enqueue(CLIP.subarray(1000));
		},
	});
	const sending = send("walk.mp4", body);
	await started.promise;
	// the daemon has the first piece on disk
	const end = Date.now() + 5000;
	while (held().length === 0 && Date.now() < end) await Bun.sleep(5);
	expect(held()).toHaveLength(1);
	daemon.tailnetDevices.setAi(DEVICE.id, false);
	try {
		off.resolve();
		expect(
			await Promise.race([sending, Bun.sleep(4000).then(() => "no answer")]),
		).toMatchObject({ status: 403 });
		expect(held()).toEqual([]);
	} finally {
		daemon.tailnetDevices.setAi(DEVICE.id, true);
	}
});

test("a conversation takes so many files and no more, also when they come at once", async () => {
	const last = PROMPT_FILES_WAITING_MAX - 3;
	for (let n = 0; n < last; n += 9)
		for (const { status } of await Promise.all(
			Array.from({ length: Math.min(9, last - n) }, (_, i) =>
				send(`photo-${n + i}.png`, PNG),
			),
		))
			expect(status).toBe(200);
	// room for three, and eight that are all let in before the first of them is here
	const all = Promise.withResolvers<void>();
	const sending = Array.from({ length: 8 }, (_, n) =>
		send(
			`rush-${n}.png`,
			new ReadableStream<Uint8Array>({
				async start(controller) {
					controller.enqueue(PNG.subarray(0, 10));
					await all.promise;
					controller.enqueue(PNG.subarray(10));
					controller.close();
				},
			}),
		),
	);
	const halves = () => held().filter((file) => file.endsWith(".tmp")).length;
	const end = Date.now() + 5000;
	while (halves() < 8 && Date.now() < end) await Bun.sleep(5);
	expect(halves()).toBe(8);
	all.resolve();
	const rush = await Promise.all(sending);
	expect(rush.filter((r) => r.status === 200)).toHaveLength(3);
	for (const refused of rush.filter((r) => r.status !== 200))
		expect(refused).toMatchObject({ status: 409, code: "prompt_files_full" });
	expect(held()).toHaveLength(PROMPT_FILES_WAITING_MAX * 2);
	// one more is refused before its bytes are here: a phone does not send a whole video to hear that
	const endless = new ReadableStream<Uint8Array>({
		start: (controller) => controller.enqueue(PNG.subarray(0, 10)),
	});
	expect(
		await Promise.race([
			send("one-more.png", endless),
			Bun.sleep(4000).then(() => "no answer"),
		]),
	).toMatchObject({ status: 409, code: "prompt_files_full" });
	// the answer to the last one that came in was lost: sent again it takes no more room
	const [came] = rush.filter((r) => r.status === 200);
	expect(await send(came?.name ?? "", PNG)).toMatchObject({
		status: 200,
		asset_id: came?.asset_id ?? "",
	});
	// another conversation has its own
	conversation = crypto.randomUUID();
	expect((await send("photo.png", PNG)).status).toBe(200);
});

test("a conversation that is not there takes no file: nobody could ever ask for it", async () => {
	conversation = NOWHERE;
	expect(await send("a.png", PNG)).toMatchObject({
		status: 404,
		code: "pi_conversation_not_found",
	});
	expect(existsSync(join(store, NOWHERE))).toBe(false);
});

test("the project the conversation makes has them, under the IDs they were given", async () => {
	const photo = await send("창가 사진.png", PNG);
	const mine = conversation;
	conversation = crypto.randomUUID();
	await send("other.png", PNG);
	// Pi asked something first: the project comes from a later message of the same conversation
	await ask([photo], mine);
	const video = await (async () => {
		const other = conversation;
		conversation = mine;
		const sent = await send("walk.mp4", CLIP);
		conversation = other;
		return sent;
	})();
	const made = await make(await ask([video], mine));
	expect(made.attachments).toEqual([
		{ asset_id: photo.asset_id ?? "", name: "창가_사진.png", kind: "image" },
		{ asset_id: video.asset_id ?? "", name: "walk.mp4", kind: "video" },
	]);
	expect(made.attachments_failed).toBeUndefined();
	const project = daemon.projects.get(made.project_id);
	const [image, clip] = project.doc.assets;
	expect(image).toMatchObject({
		id: photo.asset_id,
		kind: "image",
		props: { width: 1, height: 1 },
	});
	expect(clip).toMatchObject({ id: video.asset_id, kind: "video" });
	expect(clip?.props.duration_us).toBeGreaterThan(0);
	expect(readFileSync(join(project.dir, clip?.source?.path as string))).toEqual(
		CLIP,
	);
	// one entry of the person's own, so one undo takes them out
	const { entries } = project.history;
	expect(entries).toHaveLength(1);
	expect(entries[0]).toMatchObject({ actor: "human" });
	// nothing waits any more, and the other conversation's file still does
	expect(existsSync(join(store, mine))).toBe(false);
	expect(held()).toHaveLength(2);
	expect(
		readdirSync(join(project.dir, "media/imported")).filter((f) =>
			f.startsWith("."),
		),
	).toEqual([]);
});

test("a request without files makes the project as before, and one it does not name was taken out", async () => {
	const out = await send("taken-out.png", PNG);
	const made = await make(await ask());
	expect(made).toEqual({ ok: true, project_id: made.project_id } as never);
	expect(daemon.projects.get(made.project_id).doc.assets).toEqual([]);
	// it goes with what got no project
	expect(held()).toEqual([out.asset_id ?? "", `${out.asset_id}.json`].sort());
});

test("a file that is not the one that came stays out, is named, and the others go in", async () => {
	const good = await send("good.png", PNG);
	const bad = await send("bad.png", Buffer.concat([PNG, Buffer.from("1")]));
	const kept = join(store, conversation, bad.asset_id ?? "");
	// still a picture that can be read, only not this one
	writeFileSync(kept, Buffer.concat([PNG, Buffer.from("2")]));
	const made = await make(await ask([good, bad]));
	expect(made.attachments?.map((a) => a.asset_id)).toEqual([
		good.asset_id ?? "",
	]);
	expect(made.attachments_failed).toEqual(["bad.png"]);
	expect(
		daemon.projects.get(made.project_id).doc.assets.map((a) => a.id),
	).toEqual([good.asset_id ?? ""]);
	expect(held()).toEqual([bad.asset_id ?? "", `${bad.asset_id}.json`].sort());
});

test("a file the request names that does not wait any more is named, once", async () => {
	const here = await send("here.png", PNG);
	const gone = await send("gone.png", PNG);
	// Pi asked something back, and the answer came after the seven days of one of them
	await ask([gone]);
	for (const name of [gone.asset_id ?? "", `${gone.asset_id}.json`])
		rmSync(join(store, conversation, name));
	const made = await make(await ask([gone, here]));
	expect(made.attachments?.map((a) => a.asset_id)).toEqual([
		here.asset_id ?? "",
	]);
	expect(made.attachments_failed).toEqual(["gone.png"]);
});

test("a conversation that cannot be read when its project is made still hands over what this request names", async () => {
	const photo = await send("photo.png", PNG);
	const turn = await ask([photo]);
	unreadable.add(conversation);
	const made = await make(turn);
	expect(made).toMatchObject({
		ok: true,
		attachments: [{ asset_id: photo.asset_id ?? "" }],
	});
});

test("a project that cannot take the files is still the answer, and they wait on", async () => {
	const photo = await send("photo.png", PNG);
	const turn = await ask([photo]);
	const apply = spyOn(Project.prototype, "apply").mockImplementation(() => {
		throw new Error("ENOSPC: no space left on device");
	});
	const made = await make(turn).finally(() => apply.mockRestore());
	expect(made).toEqual({
		ok: true,
		project_id: made.project_id,
		attachments_failed: ["photo.png"],
	} as never);
	expect(daemon.projects.get(made.project_id).doc.assets).toEqual([]);
	expect(held()).toEqual(
		[photo.asset_id ?? "", `${photo.asset_id}.json`].sort(),
	);
});

test("files that went in and cannot be deleted here are in the project all the same", async () => {
	const photo = await send("photo.png", PNG);
	const turn = await ask([photo]);
	const dir = join(store, conversation);
	chmodSync(dir, 0o500);
	const made = await make(turn).finally(() => chmodSync(dir, 0o700));
	expect(made).toMatchObject({
		ok: true,
		attachments: [{ asset_id: photo.asset_id ?? "" }],
	});
	expect(made.attachments_failed).toBeUndefined();
	expect(daemon.projects.get(made.project_id).doc.assets).toHaveLength(1);
});

test("the sweep deletes nothing through a link, and goes on past what it cannot delete", () => {
	const old = new Date(Date.now() - 30 * DAY);
	const data = join(root, "swept");
	const outside = join(root, "outside");
	const folder = (...parts: string[]) => {
		const dir = join(data, "prompt-files", ...parts);
		mkdirSync(dir, { recursive: true });
		return dir;
	};
	const aged = (file: string) => {
		writeFileSync(file, "old");
		utimesSync(file, old, old);
		return file;
	};
	mkdirSync(outside);
	const theirs = aged(join(outside, "photo.png"));
	symlinkSync(outside, join(folder(), "a-link"));
	const inner = folder("b-nested", "inner");
	utimesSync(inner, old, old);
	const target = aged(join(root, "target.png"));
	symlinkSync(target, join(folder("c-file-link"), "x"));
	const locked = folder("c-locked");
	chmodSync(locked, 0);
	const mine = aged(join(folder("d-mine"), "photo"));
	dropOldPromptFiles(data);
	chmodSync(locked, 0o700);
	for (const kept of [theirs, inner, target])
		expect(existsSync(kept)).toBe(true);
	expect(existsSync(mine)).toBe(false);
	expect(existsSync(join(data, "prompt-files", "d-mine"))).toBe(false);
});

test("a file that got no project goes after seven days, and nothing else of the data folder does", async () => {
	const now = Date.now();
	const old = await send("old.png", PNG);
	const record = join(store, conversation, `${old.asset_id}.json`);
	const file: PromptFile = JSON.parse(readFileSync(record, "utf8"));
	writeFileSync(
		record,
		JSON.stringify({
			...file,
			received_at: new Date(now - 7 * DAY - 1000).toISOString(),
		}),
	);
	const young = await send("young.mp4", CLIP);
	// an upload the last daemon never finished
	const left = join(store, conversation, ".cut-off.tmp");
	writeFileSync(left, "half");
	utimesSync(left, new Date(now - 8 * DAY), new Date(now - 8 * DAY));
	const beside = join(dataDir, "beside.txt");
	writeFileSync(beside, "not a file of a request");
	utimesSync(beside, new Date(now - 90 * DAY), new Date(now - 90 * DAY));
	const mine = [young.asset_id ?? "", `${young.asset_id}.json`].sort();

	dropOldPromptFiles(dataDir, now);
	expect(held()).toEqual(mine);
	expect(existsSync(beside)).toBe(true);
	dropOldPromptFiles(dataDir, now + 6 * DAY);
	expect(held()).toEqual(mine);
	dropOldPromptFiles(dataDir, now + 8 * DAY);
	expect(existsSync(join(store, conversation))).toBe(false);
	expect(existsSync(beside)).toBe(true);
	// a data folder that never had one
	dropOldPromptFiles(join(root, "nothing"), now);
});
