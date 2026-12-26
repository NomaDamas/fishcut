// `workspace adopt` moves a project folder (#2703): the publish records and the person's 완료 value that name the folder
// move with it, so the 지표 page and the project list see one project before and after. Invented projects and posts in
// temporary folders; no service is called.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	serializeDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { physicalPath } from "@fishcut/core/protocol/project-folder";
import {
	MemoryVault,
	Publisher,
	type PublishingMetricsRead,
	PublishingStore,
	type PublishRecord,
	tokenAccount,
} from "@fishcut/core/publishing";
import {
	ProjectDone,
	ProjectDoneStore,
} from "../../server/src/project-done.ts";
import { adoptProjects } from "../src/workspace.ts";

// The daemon's route, loaded at run time: through the export page it brings DOM types this program must not have.
const ROUTES = "../../server/src/publishing/publishing.ts";
const { publishingRoute } = (await import(ROUTES)) as {
	publishingRoute: (
		method: string,
		parts: readonly string[],
		body: () => Promise<object>,
		publisher: Publisher,
		local: boolean,
	) => Promise<unknown>;
};

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// recent: the 30-day rule deletes older YouTube data when the routes read
const AT = new Date(Date.now() - 86_400_000).toISOString();

const LEFTOVER = "destination has publishing data or a done mark";
const RENAME =
	"rename the old project folder and run fishcut workspace adopt again";

type World = ReturnType<typeof world>;

/** An old projects folder, a workspace and a publisher with one connected channel. */
function world() {
	const root = physicalPath(
		mkdtempSync(join("/tmp", "fishcut-adopt-records-test.")),
	);
	dirs.push(root);
	const workspace = join(root, ".fishcut");
	const projects = join(workspace, "projects");
	const from = join(root, "old");
	mkdirSync(from);
	const vault = new MemoryVault();
	const publisher = new Publisher({
		dir: join(workspace, "publishing"),
		vault,
	});
	const channel = {
		id: "yt",
		platform: "tiktok" as const,
		name: "sample channel",
		account: { id: "account-1", title: "sample" },
		createdAt: AT,
	};
	publisher.store.saveChannel(channel);
	vault.set(
		tokenAccount("yt"),
		JSON.stringify({
			platform: "tiktok",
			channelId: "yt",
			refreshToken: "x",
		}),
	);
	const make = (dir: string, name: string) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "document.json"),
			serializeDocument(createDocument({ name })),
		);
		return dir;
	};
	const publish = (id: string, project: string) => {
		const record: PublishRecord = {
			id,
			project,
			channelId: "yt",
			platform: "tiktok",
			filename: "x.mp4",
			sha256: id,
			bytes: 1,
			title: `video ${id}`,
			privacy: "public",
			postId: `post-${id}`,
			status: "complete",
			approval: "a",
			createdAt: AT,
		};
		publisher.store.saveRecord(record);
	};
	/** The folder each record names. */
	const folders = () =>
		Object.fromEntries(
			publisher.store.records().map((r) => [r.id, r.project] as const),
		);
	/** How many projects the 지표 page sees among the records. */
	const videos = async () => {
		const answer = (await publishingRoute(
			"GET",
			["api", "publishing", "metrics"],
			async () => ({}),
			publisher,
			false,
		)) as unknown as PublishingMetricsRead;
		return new Set(answer.records.map((r) => r.project?.key)).size;
	};
	const words = (dir: string, title: string) =>
		publisher.store.saveCopy(
			dir,
			{ title, description: "", tags: [], pinnedComment: "" },
			"first",
		);
	const done = new ProjectDone(new ProjectDoneStore(workspace), () =>
		publisher.store.records(),
	);
	const adopt = (apply = true) =>
		adoptProjects(from, projects, apply, workspace, { HOME: root });
	return {
		root,
		workspace,
		projects,
		from,
		channel,
		publisher,
		make,
		publish,
		words,
		folders,
		videos,
		done,
		adopt,
	};
}

describe("workspace adopt and what names the old folder (#2703)", () => {
	// no words or channel were saved for it: state.json does not name the folder
	test("a published project keeps its records, its place in the metrics and its 완료", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		const target = join(w.projects, "first");
		w.publish("before", source);
		expect(w.done.of(source)).toMatchObject({ done: true, by: "published" });

		await w.adopt(false);
		expect(w.folders()).toEqual({ before: source });

		expect((await w.adopt())[0]?.status).toBe("moved");
		expect(w.folders()).toEqual({ before: target });
		expect(w.done.of(target)).toMatchObject({ done: true, by: "published" });
		// an upload after the move records the new folder
		w.publish("after", target);
		expect(await w.videos()).toBe(1);
	});

	for (const moved of [
		"the first video only",
		"the 새 판 only",
		"both",
	] as const)
		test(`a video and its 새 판 stay one after adopting ${moved}`, async () => {
			const w = world();
			const elsewhere = join(w.root, "elsewhere");
			const first = w.make(
				join(moved === "the 새 판 only" ? elsewhere : w.from, "first"),
				"first",
			);
			const second = w.make(
				join(moved === "the first video only" ? elsewhere : w.from, "second"),
				"second",
			);
			w.publisher.store.recordEdition(first, second);
			w.publish("first", first);
			w.publish("second", second);
			expect(await w.videos()).toBe(1);

			await w.adopt();
			const now = (dir: string) =>
				dir.startsWith(`${w.from}/`)
					? join(w.projects, dir.slice(w.from.length + 1))
					: dir;
			expect(w.folders()).toEqual({ first: now(first), second: now(second) });
			expect(await w.videos()).toBe(1);
		});

	test("a person's 완료 and 진행 중 follow the folder", async () => {
		const w = world();
		const kept = w.make(join(w.from, "kept"), "kept");
		const reopened = w.make(join(w.from, "reopened"), "reopened");
		w.publish("reopened", reopened);
		w.done.set(kept, "done", new Date(AT));
		w.done.set(reopened, "active");
		const before = [w.done.of(kept), w.done.of(reopened)];

		await w.adopt();
		expect([
			w.done.of(join(w.projects, "kept")),
			w.done.of(join(w.projects, "reopened")),
		]).toEqual(before);
		expect(w.done.store.read().map((e) => e.path)).toEqual([
			join(w.projects, "kept"),
			join(w.projects, "reopened"),
		]);
	});

	test("a run that stopped between two records is finished by the next one", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		const target = join(w.projects, "first");
		w.publisher.store.saveCopy(
			source,
			{ title: "words", description: "", tags: [], pinnedComment: "" },
			"first",
		);
		w.publish("one", source);
		w.publish("two", source);
		w.done.set(source, "done");

		const save = PublishingStore.prototype.saveRecord;
		let calls = 0;
		const stop = spyOn(
			PublishingStore.prototype,
			"saveRecord",
		).mockImplementation(function (this: PublishingStore, record) {
			if (calls++ > 0) throw new Error("stopped here");
			save.call(this, record);
		});
		try {
			await expect(w.adopt()).rejects.toThrow("stopped here");
		} finally {
			stop.mockRestore();
		}
		expect(existsSync(join(target, "document.json"))).toBe(true);
		expect(Object.values(w.folders()).sort()).toEqual([source, target].sort());

		expect((await w.adopt())[0]?.status).toBe("moved");
		expect(w.folders()).toEqual({ one: target, two: target });
		expect(w.publisher.store.state().copies[target]?.title).toBe("words");
		expect(w.done.of(target)).toMatchObject({ done: true, by: "person" });
		const journal = join(w.workspace, ".adoptions");
		expect(
			readdirSync(journal).flatMap((d) => readdirSync(join(journal, d))),
		).toEqual([]);
	});

	// the worker that sends writes the record again when it ends, with the folder it started with
	test("a project whose upload still runs is not moved", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		w.publish("sending", source);
		const [record] = w.publisher.store.records();
		if (!record) throw new Error("no record");
		w.publisher.store.saveRecord({
			...record,
			status: "uploading",
			pid: process.pid,
		});

		expect((await w.adopt())[0]).toMatchObject({
			status: "skipped",
			reason: "publish in progress",
		});
		expect(existsSync(join(source, "document.json"))).toBe(true);
		expect(w.folders()).toEqual({ sending: source });
	});

	test("the records of two projects are not put together", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		const target = join(w.projects, "first");
		w.publish("mine", source);
		// an earlier project at the new place, gone from the folder since
		w.publish("earlier", target);

		const [row] = await w.adopt();
		expect(row).toMatchObject({ status: "skipped", reason: LEFTOVER });
		// a rename would leave this project's own records at the old path
		expect(row?.action).toBeUndefined();
		expect(existsSync(join(source, "document.json"))).toBe(true);
		expect(w.folders()).toEqual({ mine: source, earlier: target });
	});

	// an earlier project of the same name is gone from the new place, and what named it is still there (#2770)
	for (const [left, leave] of [
		["a publish record", (w, at) => w.publish("earlier", at)],
		["saved words", (w, at) => w.words(at, "earlier words")],
		["a 완료 value", (w, at) => w.done.set(at, "done")],
		[
			"a record kept for a disconnected channel",
			(w, at) => {
				w.publish("earlier", at);
				w.publisher.store.preserveChannelData(w.channel);
			},
		],
	] as [string, (w: World, at: string) => void][])
		test(`a project with nothing of its own is not given ${left} left at the new place`, async () => {
			const w = world();
			const source = w.make(join(w.from, "first"), "first");
			const target = join(w.projects, "first");
			leave(w, target);

			for (const apply of [false, true]) {
				const [row] = await w.adopt(apply);
				expect(row).toMatchObject({
					status: "skipped",
					reason: LEFTOVER,
					action: RENAME,
				});
			}
			expect(existsSync(join(source, "document.json"))).toBe(true);

			// doing what it says gives a project that has nothing of the earlier one
			renameSync(source, join(w.from, "first again"));
			expect((await w.adopt())[0]?.status).toBe("moved");
			const moved = join(w.projects, "first again");
			expect(w.done.of(moved).done).toBe(false);
			expect(w.publisher.store.state().copies[moved]).toBeUndefined();
			expect(Object.values(w.folders())).not.toContain(moved);
		});

	test("a rename is not advised to a project that has a 완료 value of its own", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		w.done.set(source, "done");
		w.publish("earlier", join(w.projects, "first"));

		const [row] = await w.adopt();
		expect(row).toMatchObject({ status: "skipped", reason: LEFTOVER });
		expect(row?.action).toBeUndefined();
		expect(w.done.of(source)).toMatchObject({ done: true, by: "person" });
	});

	test("a rename is not advised while another project uses files of this one", async () => {
		const w = world();
		w.make(join(w.from, "first"), "first");
		writeFileSync(join(w.from, "first", "shared.png"), "image bytes");
		const user = join(w.from, "second");
		mkdirSync(user);
		writeFileSync(
			join(user, "document.json"),
			serializeDocument({
				...createDocument({ name: "second" }),
				assets: [
					createAsset(createDefaultKinds(), {
						kind: "image",
						props: { width: 1, height: 1 },
						source: {
							root: "project",
							path: "image.png",
							sha256: new Bun.CryptoHasher("sha256")
								.update("image bytes")
								.digest("hex"),
						},
					}),
				],
			}),
		);
		symlinkSync("../first/shared.png", join(user, "image.png"));
		w.done.set(join(w.projects, "first"), "done");

		const [row, sibling] = await w.adopt();
		expect(row).toMatchObject({ status: "skipped", reason: LEFTOVER });
		expect(row?.action).toBeUndefined();
		// the sibling is read and does use them, at their current place
		expect(sibling?.reason).toContain(
			"depends on its current project location",
		);
	});

	// the results are moved after the records: a run that stops there leaves neither behind (#2770)
	test("a run that stopped at the results has moved the records, and the next one keeps what was changed since", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		const target = join(w.projects, "first");
		w.publish("one", source);
		w.words(source, "words");
		w.done.set(source, "done", new Date(AT));
		mkdirSync(join(source, "exports"));
		symlinkSync("../document.json", join(source, "exports", "link"));

		await expect(w.adopt()).rejects.toThrow("linked or special result");
		expect(w.folders()).toEqual({ one: target });
		expect(w.publisher.store.state().copies[target]?.title).toBe("words");
		expect(w.done.of(target)).toMatchObject({ done: true, by: "person" });

		// the person goes on at the new place
		w.words(target, "new words");
		w.done.set(target, "active");
		rmSync(join(target, "exports", "link"));
		expect((await w.adopt())[0]?.status).toBe("moved");
		expect(w.publisher.store.state().copies[target]?.title).toBe("new words");
		expect(w.done.of(target)).toMatchObject({
			done: false,
			override: "active",
		});
	});

	// stopped before the 완료 value: both folders have one, and the later one is what the person means
	test("a 완료 value set at the new place while a run stood stopped is not written over", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		const target = join(w.projects, "first");
		w.publish("one", source);
		w.done.set(source, "done", new Date(AT));

		const stop = spyOn(
			PublishingStore.prototype,
			"saveRecord",
		).mockImplementation(() => {
			throw new Error("stopped here");
		});
		try {
			await expect(w.adopt()).rejects.toThrow("stopped here");
		} finally {
			stop.mockRestore();
		}
		w.done.set(target, "active");

		expect((await w.adopt())[0]?.status).toBe("moved");
		expect(w.done.store.read()).toMatchObject([
			{ path: target, state: "active" },
		]);
	});

	test("of two 완료 values for one folder after a move, the later one stays", () => {
		const earlier = new Date("2026-01-01T00:00:00Z");
		const later = new Date("2026-02-01T00:00:00Z");
		for (const [mine, there, stays] of [
			[earlier, later, "active"],
			[later, earlier, "done"],
			[earlier, earlier, "done"],
		] as const) {
			const w = world();
			w.done.set("/old/first", "done", mine);
			w.done.set("/new/first", "active", there);
			w.done.store.move("/old/first", "/new/first");
			expect(w.done.store.read()).toMatchObject([
				{ path: "/new/first", state: stays },
			]);
		}
	});

	// the channel comes back later and attaches them: they must still be of another folder then (#2770)
	test("the records of a project are not put beside kept ones of an earlier project", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		const target = join(w.projects, "first");
		w.publish("earlier", target);
		w.publisher.store.preserveChannelData(w.channel);
		w.publish("mine", source);

		const [row] = await w.adopt();
		expect(row).toMatchObject({ status: "skipped", reason: LEFTOVER });
		expect(row?.action).toBeUndefined();
		w.publisher.store.saveChannel(w.channel);
		w.publisher.store.attachPreserved(w.channel);
		expect(w.folders()).toEqual({ mine: source, earlier: target });
	});

	test("a kept file that cannot be read stops nothing", async () => {
		const w = world();
		w.make(join(w.from, "first"), "first");
		const kept = join(w.workspace, "publishing", "preserved");
		mkdirSync(kept, { recursive: true });
		writeFileSync(join(kept, "tiktok-damaged.json"), "not json");

		expect((await w.adopt())[0]?.status).toBe("moved");
	});

	test("the records kept for a disconnected channel move too", async () => {
		const w = world();
		const source = w.make(join(w.from, "first"), "first");
		w.publish("kept", source);
		w.publisher.store.preserveChannelData(w.channel);
		expect(w.folders()).toEqual({});

		await w.adopt();
		w.publisher.store.saveChannel(w.channel);
		w.publisher.store.attachPreserved(w.channel);
		expect(w.folders()).toEqual({ kept: join(w.projects, "first") });
	});
});
