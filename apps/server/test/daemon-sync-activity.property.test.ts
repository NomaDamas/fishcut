import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Daemon } from "../src/daemon.ts";

// a351463d0: a build refresh must see every sync in progress, including a channel with multiple readers.
test("daemon health becomes idle only after the last distinct channel finishes syncing", async () => {
	const root = mkdtempSync("/tmp/fc-sync-activity.");
	const time = "2026-01-02T03:04:05Z";
	const daemon = new Daemon({
		dataDir: root,
		projectsRoot: join(root, "projects"),
		channelSync: { auto: false },
	});
	daemon.start();
	const ids = ["one", "two", "three"];
	const waiting = new Map<
		string,
		ReturnType<typeof Promise.withResolvers<void>>
	>();
	const sync = spyOn(daemon.publisher, "syncChannel").mockImplementation(
		async (id) => {
			const barrier = waiting.get(id);
			if (!barrier) throw new Error(`unexpected sync ${id}`);
			await barrier.promise;
			return {
				channelId: id,
				platform: "instagram",
				name: id,
				status: "synced",
				attemptedAt: time,
				listed: 0,
				added: 0,
				observed: 0,
				errors: [],
			};
		},
	);
	const health = async (jobs: number) => {
		const r = await fetch("http://localhost/health", {
			unix: daemon.socketPath,
		});
		expect(await r.json()).toMatchObject({
			idle: jobs === 0,
			activity: { jobs },
		});
	};
	try {
		for (const id of ids)
			daemon.publisher.store.saveChannel({
				id,
				name: id,
				platform: "instagram",
				createdAt: time,
			});
		await health(0);
		for (let mask = 1; mask < 8; mask++) {
			const active = ids.filter((_, i) => (mask & (1 << i)) !== 0);
			const promises = new Map<string, Promise<unknown>>();
			const before = sync.mock.calls.length;
			for (const id of active) {
				waiting.set(id, Promise.withResolvers<void>());
				const first = daemon.channelSync.sync(id, true);
				expect(daemon.channelSync.sync(id, false)).toBe(first);
				promises.set(id, first);
			}
			expect(sync.mock.calls.length - before).toBe(active.length);
			await health(active.length);
			for (const [i, id] of active.toReversed().entries()) {
				waiting.get(id)?.resolve();
				await promises.get(id);
				await health(active.length - i - 1);
			}
		}
	} finally {
		for (const barrier of waiting.values()) barrier.resolve();
		sync.mockRestore();
		await daemon.stop();
		rmSync(root, { recursive: true, force: true });
	}
});
