// What a disconnect keeps and `publish restore` (glossary 보존, 복구; #1769) through the daemon's publishing routes, on a
// publisher with saved state and an in-memory token vault. The copy restored is the real answer of
// `GET /api/publishing/metrics` of another publisher, so the read model's own shape is what the restore must read.
// No service is called.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	type Channel,
	MemoryVault,
	type MetricSnapshot,
	Publisher,
	type PublishRecord,
} from "@fishcut/core/publishing";
import type { ApiError } from "../src/errors.ts";
import { publishingRoute } from "../src/publishing/publishing.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

function folder(): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-restore-routes-"));
	dirs.push(dir);
	return dir;
}
const channel = (id: string, account: string): Channel => ({
	id,
	platform: "tiktok",
	name: id,
	account: { id: account, title: id },
	createdAt: ago(20),
});
const record = (id: string, channelId: string): PublishRecord => ({
	id,
	project: "/p",
	channelId,
	platform: "tiktok",
	filename: "x.mp4",
	sha256: `sha-${id}`,
	bytes: 1,
	title: `post ${id}`,
	privacy: "public",
	status: "complete",
	postId: `post-${id}`,
	approval: "a",
	createdAt: ago(4),
});
const snap = (recordId: string, at: string, views: number): MetricSnapshot => ({
	recordId,
	platform: "tiktok",
	fetchedAt: at,
	values: { views },
	gaps: [],
});

/** A publisher whose channel "old" has two records with metrics and an analysis row of three videos. */
function withOld(account = "acct-1") {
	const dir = folder();
	const p = new Publisher({
		dir: join(dir, "publishing"),
		vault: new MemoryVault(),
	});
	p.store.saveChannel(channel("old", account));
	for (const id of ["r1", "r2"]) {
		p.store.saveRecord(record(id, "old"));
		p.store.saveSnapshot(snap(id, ago(3), 10));
		p.store.saveSnapshot(snap(id, ago(2), 20));
	}
	p.store.saveChannelAnalysis({
		version: 1,
		channels: [
			{
				channelId: "old",
				videos: ["a", "b", "c"].map((v, i) => ({
					id: `tiktok:${v}`,
					platform: "tiktok" as const,
					videoId: v,
					channelId: "old",
					title: `video ${v}`,
					publishedAt: ago(10),
					seenAt: ago(1),
					observations: [
						snap(`tiktok:${v}`, ago(3), i),
						snap(`tiktok:${v}`, ago(2), i + 1),
					],
					retention: [],
				})),
				stats: [{ fetchedAt: ago(2), followers: 5 }],
				errors: [],
			},
		],
		unmapped: [],
	});
	return { dir, p };
}

const call = (
	p: Publisher,
	method: string,
	path: string,
	body: { [key: string]: Json } = {},
	local = true,
) =>
	publishingRoute(
		method,
		path.split("/").filter(Boolean),
		async () => body,
		p,
		local,
	) as Promise<{ [key: string]: Json }>;

const failure = async (run: () => Promise<unknown>) => {
	try {
		await run();
	} catch (error) {
		return error as ApiError;
	}
	throw new Error("expected the route to fail");
};

/** The copy a person saves: the real answer of the metrics route. */
async function savedCopy(p: Publisher, dir: string) {
	const answer = await call(p, "GET", "/api/publishing/metrics");
	const file = join(dir, "copy.json");
	writeFileSync(file, JSON.stringify(answer));
	return file;
}

describe("POST /api/publishing/channels/:ref/disconnect", () => {
	test("the answer says what is preserved and until when; the metrics route no longer shows it", async () => {
		const { p } = withOld();
		const answer = await call(
			p,
			"POST",
			"/api/publishing/channels/old/disconnect",
		);
		expect(answer).toMatchObject({
			ok: true,
			channel: "old",
			preserved: { records: 2, videos: 3, observations: 6 },
		});
		const until = Date.parse((answer.preserved as { until: string }).until);
		expect(Math.abs(until - (Date.now() + 30 * DAY))).toBeLessThan(60_000);
		const after = await call(p, "GET", "/api/publishing/metrics");
		expect(after.channels).toEqual([]);
		expect(after.records).toEqual([]);
		expect(
			(after.channel_analysis as { channels: unknown[] }).channels,
		).toEqual([]);
	});
});

describe("POST /api/publishing/channels/:ref/restore", () => {
	// `?curves=newest` leaves the older curves out (#2865), so a copy is the answer without it
	test("a copy of the default answer carries every stored curve", async () => {
		const source = withOld();
		const analysis = source.p.store.channelAnalysis();
		const curves = [ago(3), ago(2)].map((fetchedAt) => ({
			fetchedAt,
			points: [{ elapsed: 1, ratio: 0.5 }],
		}));
		if (!analysis) throw new Error("no analysis");
		source.p.store.saveChannelAnalysis({
			...analysis,
			channels: analysis.channels.map((c) => ({
				...c,
				videos: c.videos.map((v) => ({ ...v, retention: curves })),
			})),
		});
		const file = await savedCopy(source.p, source.dir);
		const target = new Publisher({
			dir: join(folder(), "publishing"),
			vault: new MemoryVault(),
		});
		target.store.saveChannel(channel("new", "acct-1"));
		const done = await call(
			target,
			"POST",
			"/api/publishing/channels/new/restore",
			{ file, from: "old" },
		);
		expect(done).toMatchObject({ retention_added: 6 });
		expect(
			target.store
				.channelAnalysis()
				?.channels[0]?.videos.map((v) => v.retention),
		).toEqual([curves, curves, curves]);
	});

	test("a copy of the metrics answer goes into the new channel: a dry run first, then the real run, then nothing more to add", async () => {
		const source = withOld();
		const file = await savedCopy(source.p, source.dir);
		const target = new Publisher({
			dir: join(folder(), "publishing"),
			vault: new MemoryVault(),
		});
		target.store.saveChannel(channel("new", "acct-1"));
		const url = "/api/publishing/channels/new/restore";

		const dry = await call(target, "POST", url, {
			file,
			from: "old",
			dry_run: true,
		});
		expect(dry).toMatchObject({
			ok: true,
			dry_run: true,
			channel: "new",
			videos: { matched: 0, added: 3 },
			observations_added: 6,
			followers_added: 1,
			records: { restored: 2, skipped: 0 },
			record_observations_added: 4,
		});
		expect(target.store.records()).toEqual([]);

		const real = await call(target, "POST", url, { file, from: "old" });
		expect<unknown>({ ...real, dry_run: true }).toEqual(dry);
		const metrics = await call(target, "GET", "/api/publishing/metrics");
		const rows = metrics.records as {
			channelId: string;
			observations: unknown[];
		}[];
		expect(rows.map((r) => [r.channelId, r.observations.length])).toEqual([
			["new", 2],
			["new", 2],
		]);
		const analysis = (
			metrics.channel_analysis as {
				channels: { channelId: string; videos: unknown[] }[];
			}
		).channels;
		expect(analysis.map((c) => [c.channelId, c.videos.length])).toEqual([
			["new", 3],
		]);

		const again = await call(target, "POST", url, { file, from: "old" });
		expect(again).toMatchObject({
			videos: { matched: 3, added: 0 },
			observations_added: 0,
			records: { restored: 0, skipped: 2 },
			record_observations_added: 0,
		});
	});

	test("the port refuses it, like a disconnect", async () => {
		const { p, dir } = withOld();
		const file = await savedCopy(p, dir);
		const refused = await failure(() =>
			call(
				p,
				"POST",
				"/api/publishing/channels/old/restore",
				{ file, from: "old" },
				false,
			),
		);
		expect(refused.status).toBe(403);
		expect(refused.body.code).toBe("socket_only");
	});

	test("refusals: no absolute path, no source channel, no file, a bad copy, another account", async () => {
		const { p, dir } = withOld();
		p.store.saveChannel(channel("other-account", "acct-2"));
		const file = await savedCopy(p, dir);
		const url = (ref: string) => `/api/publishing/channels/${ref}/restore`;
		expect(
			(
				await failure(() =>
					call(p, "POST", url("old"), { file: "copy.json", from: "old" }),
				)
			).body.code,
		).toBe("path_not_absolute");
		expect(
			(await failure(() => call(p, "POST", url("old"), { file }))).body.code,
		).toBe("bad_params");
		expect(
			(
				await failure(() =>
					call(p, "POST", url("old"), {
						file: join(dir, "missing.json"),
						from: "old",
					}),
				)
			).body.code,
		).toBe("bad_params");
		const notACopy = join(dir, "not-a-copy.json");
		writeFileSync(notACopy, JSON.stringify({ hello: "world" }));
		const bad = await failure(() =>
			call(p, "POST", url("old"), { file: notACopy, from: "old" }),
		);
		expect([bad.status, bad.body.code]).toEqual([400, "bad_copy"]);
		const other = await failure(() =>
			call(p, "POST", url("other-account"), { file, from: "old" }),
		);
		expect([other.status, other.body.code]).toEqual([400, "account_mismatch"]);
		expect(other.body.message).toContain("acct-1");
		expect(other.body.message).toContain("acct-2");
		// the person who knows better can say so
		const forced = await call(p, "POST", url("other-account"), {
			file,
			from: "old",
			other_account: true,
		});
		expect(forced.ok).toBe(true);
	});
});
