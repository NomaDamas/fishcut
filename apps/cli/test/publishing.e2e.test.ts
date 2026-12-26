// Publishing through the real daemon and CLI (#947 row 38; glossary 게시). The three services are one fake platform server on
// 127.0.0.1 (packages/core/publishing/test/fake-platform-server.ts); the daemon runs with FISHCUT_API_FAKE_ONLY=1, so it can
// reach nothing else, fake app clients in its environment, and a keychain service nothing uses (the tokens of this run go to
// that service and are deleted at the end). NO real service, NO real consent, NO real upload.
//   connect    `publish connect` prints the address to open (YouTube: what connecting agrees to, before it, #1283); the
//              "browser" follows it; the channel shows as connected and the token is in the keychain only (no file of the
//              data folder or the project holds it)
//   upload     `publish review` writes out what would be sent and a hash; an upload without the hash, or with another hash,
//              sends nothing; with the right hash it sends once and leaves a record; the same render is refused the second time
//   window     a window session cookie replayed by another client on 127.0.0.1 (Host and Origin as a browser sends them)
//              cannot disconnect, gets no sign-in address or state from connect, and cannot complete Instagram with a guessed
//              state or a bare token; the person's browser (the address the daemon opened) still finishes both (#947 row 58)
////   built-in   a second daemon with a built-in app client file and no own YouTube app: `publish status` names the built-in
//              client, `publish connect youtube` signs in with it, `publish app set` makes the own app win for new
//              connections and `publish app clear` goes back (#1120); Instagram and TikTok connect through the auth relay
//              (the real relay code on 127.0.0.1 in front of the fake services) with no app set up (#1121)
//   schedule   `publish upload --at` keeps the approved upload (a wrong hash or a time not ahead is refused); the daemon sends it
//              at the time through the same upload, holds the Mac awake (a stand-in program) while it waits, shows it in
//              `publish schedule list` and `publish records`, a canceled one is never sent, and a file changed after the
//              approval ends `refused` with nothing sent (#1596)
//   secrets    nothing printed or written by any step holds a token, a secret or the fixture's tokens
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { EXPORT_RECORDS } from "@fishcut/core/protocol/output-folder";
import { BUILT_IN_APPS_FILE_ENV } from "../../../packages/core/publishing/apps.ts";
import {
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
} from "../../../packages/core/publishing/instagram-groups.ts";
import { PRESERVE_DAYS } from "../../../packages/core/publishing/preserve.ts";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import {
	type FakeRelay,
	startFakeRelay,
} from "../../../packages/core/publishing/test/fake-relay.ts";
import { recordingBrowser } from "../../../packages/core/publishing/test/recording-browser.ts";
import { YOUTUBE_CLI_CONSENT } from "../../../packages/core/publishing/youtube-notice.ts";
import {
	CLI_MAIN,
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const SERVICE = `fishcut-test-publish-${process.pid}-${Date.now()}`;
const YT_REFRESH = "test-yt-refresh-CANARY-0001";
const IG_PAGE = "test-ig-page-CANARY-0002";
const TT_REFRESH = "test-tt-refresh-CANARY-0003";
const APP_SECRET = "test-meta-secret-CANARY-0004";
let root: string;
let daemon: RunningDaemon;
let fake: FakeServer;
let project: string;
let output: string;
let publishDir: string;
let browser: ReturnType<typeof recordingBrowser>;
const printed: string[] = [];

/** The environment of the daemon of this file (started again by the restart test). */
const daemonEnv = (): Record<string, string> => ({
	FISHCUT_BROWSER: browser.program,
	FISHCUT_OUTPUT_DIR: join(root, "results"),
	FISHCUT_API_FAKE_ONLY: "1",
	// the sync tests press the button; the daemon's own timer (first look after 60 s) must not read the fake service meanwhile
	FISHCUT_CHANNEL_SYNC: "off",
	FISHCUT_API_BASE_YOUTUBE: fake.url,
	FISHCUT_API_BASE_INSTAGRAM: fake.url,
	FISHCUT_API_BASE_TIKTOK: fake.url,
	FISHCUT_API_BASE_DRIVE: fake.url,
	FISHCUT_PUBLISH_POLL_MS: "0",
	FISHCUT_SCHEDULE_TICK_MS: "100",
	FISHCUT_SLEEP_HOLD: join(root, "sleep-hold"),
	FISHCUT_KEYCHAIN_SERVICE: SERVICE,
	FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
	FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
	FISHCUT_INSTAGRAM_APP_ID: "123456789",
	FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
	FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
	FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
	FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
});

beforeAll(async () => {
	root = tempDir("fc-publish.");
	fake = startFakePlatforms();
	browser = recordingBrowser(root);
	project = join(root, "short");
	// Stands in for `caffeinate -i -w <daemon pid>`: record the arguments, then wait to be stopped.
	writeFileSync(
		join(root, "sleep-hold"),
		`#!/bin/sh
printf '%s\\n' "$*" >> "${join(root, "sleep-hold.log")}"
exec sleep 120
`,
		{ mode: 0o755 },
	);
	daemon = await startDaemon(root, daemonEnv());
});

afterAll(async () => {
	await daemon?.stop();
	fake?.stop();
	// the keychain items this run made, under the throwaway service
	if (process.platform === "darwin")
		for (let i = 0; i < 20; i++)
			if (
				Bun.spawnSync(["security", "delete-generic-password", "-s", SERVICE], {
					stdout: "ignore",
					stderr: "ignore",
				}).exitCode !== 0
			)
				break;
	cleanup(root);
});

const run = async (args: string[], withProject = false) => {
	const r = await cli(daemon.dataDir, [
		...(withProject ? ["--project", project] : []),
		...args,
	]);
	printed.push(r.stdout, r.stderr);
	return r;
};
const runJson = (args: string[], withProject = false) =>
	run([...args, "--json"], withProject);

async function expectSleepHold(pid: number) {
	// The daemon reports held once spawn returns, before the stand-in can write its arguments.
	const path = join(root, "sleep-hold.log");
	const expected = `-i -w ${pid}`;
	const until = Date.now() + 2000;
	let lines: string[] = [];
	do {
		if (existsSync(path)) lines = readFileSync(path, "utf8").split("\n");
		if (lines.includes(expected)) break;
		await Bun.sleep(20);
	} while (Date.now() < until);
	expect(lines).toContain(expected);
}

async function browse(authorizeUrl: string) {
	const hop = await fetch(authorizeUrl, { redirect: "manual" });
	await fetch(hop.headers.get("location") ?? "");
}

function textFiles(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const s = statSync(p, { throwIfNoEntry: false });
		if (!s) continue;
		if (s.isDirectory()) textFiles(p, out);
		else if (s.size < 5_000_000 && !/\.(sock|mp4)$/.test(name)) out.push(p);
	}
	return out;
}

describe.skipIf(process.platform !== "darwin")(
	"publishing through the daemon",
	() => {
		test("help lists the publish commands", async () => {
			const h = await run(["--help"]);
			for (const sub of [
				"publish status",
				"publish connect",
				"publish complete",
				"publish disconnect",
				"publish restore",
				"publish review",
				"publish upload",
				"publish schedule",
				"publish sync",
				"publish app",
				"publish connect drive",
				"publish drive",
				"publish pinned",
				"publish defaults",
				"publish exposure",
			])
				expect(h.stdout).toContain(sub);
			// each service's own number of days comes from the table, not one number for all
			expect(h.stdout).toContain(
				`TikTok ${PRESERVE_DAYS.tiktok} days, Instagram ${PRESERVE_DAYS.instagram} days, YouTube ${PRESERVE_DAYS.youtube} days`,
			);
		});

		// These cases start several CLI processes on one shared daemon. Bun's 5s
		// default can interrupt a job and strand the rest of the fixture.
		// covers(command): publish-connect
		test("connect: YouTube and TikTok through the one-time server, Instagram by the pasted address; tokens only in the keychain", async () => {
			const status = await runJson(["publish", "status"]);
			expect(status.code, status.stderr).toBe(0);
			expect(
				status.json.apps.map(
					(a: { platform: string; configured: boolean }) =>
						`${a.platform}:${a.configured}`,
				),
			).toEqual(["youtube:true", "instagram:true", "tiktok:true"]);

			// a person at the terminal reads what connecting agrees to before the address to open
			const words = (await run(["publish", "connect", "youtube"])).stdout;
			expect(words).toContain(YOUTUBE_CLI_CONSENT);
			expect(words.indexOf(YOUTUBE_CLI_CONSENT)).toBeLessThan(
				words.indexOf("open this address"),
			);

			const yt = await runJson([
				"publish",
				"connect",
				"youtube",
				"--name",
				"Main",
			]);
			expect(yt.code, yt.stderr).toBe(0);
			expect(yt.json.connection.authorizeUrl).toContain(`${fake.url}/auth`);
			expect(yt.json.consent).toBe(YOUTUBE_CLI_CONSENT);
			await browse(yt.json.connection.authorizeUrl);
			const tt = await runJson([
				"publish",
				"connect",
				"tiktok",
				"--name",
				"Clips",
			]);
			expect(tt.json.consent).toBeUndefined();
			await browse(tt.json.connection.authorizeUrl);
			const ig = await runJson([
				"publish",
				"connect",
				"instagram",
				"--name",
				"Reels",
			]);
			const state = new URL(ig.json.connection.authorizeUrl).searchParams.get(
				"state",
			);
			const done = await runJson([
				"publish",
				"complete",
				ig.json.connection.id,
				"--redirect",
				`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
			]);
			expect(done.code, done.stderr).toBe(0);

			let channels: {
				id: string;
				name: string;
				platform: string;
				connected: boolean;
			}[] = [];
			for (let i = 0; i < 100; i++) {
				channels = (await runJson(["publish", "channels"])).json.channels;
				if (channels.length === 3 && channels.every((c) => c.connected)) break;
				await Bun.sleep(50);
			}
			expect(
				channels.map((c) => `${c.name}:${c.platform}:${c.connected}`).sort(),
			).toEqual([
				"Clips:tiktok:true",
				"Main:youtube:true",
				"Reels:instagram:true",
			]);
			const text = await run(["publish", "channels"]);
			expect(text.stdout).toContain("Main");
			expect(text.stdout).toContain("connected");
			// the tokens are in the keychain (named items), not in a file
			const keychain = Bun.spawnSync(
				[
					"security",
					"find-generic-password",
					"-s",
					SERVICE,
					"-a",
					`fishcut-token:${channels[0]?.id}`,
				],
				{ stdout: "ignore", stderr: "ignore" },
			);
			expect(keychain.exitCode).toBe(0);
		}, 30_000);

		// covers(command): publish-manage
		test("post management binds CLI file bytes and disallows an edit on GET", async () => {
			const make = (phase: string, params: object, ...extra: string[]) =>
				runJson([
					"publish",
					"manage",
					phase,
					"Main",
					"--params",
					JSON.stringify(params),
					...extra,
				]);
			const changes = {
				action: "caption_add",
				video_id: "vid123456789",
				language: "ko",
			};
			const track = join(root, "sample.srt");
			const frame = "1\n00:00:00,000 --> 00:00:02,000\n";
			writeFileSync(track, `${frame}안녕하세요.\n`);
			const review = await make("review", changes, "--file", track);
			expect(review.code, review.stderr).toBe(0);
			const hash = review.json.review.hash;
			expect(hash).toMatch(/^[0-9a-f]{64}$/);
			expect(review.json.review.lines.join(" ")).toContain("안녕하세요.");
			writeFileSync(track, `${frame}Changed\n`);
			expect(
				(await make("apply", changes, "--file", track, "--approve", hash)).json
					.error.code,
			).toBe("approval_mismatch");
			expect(
				(
					await make("get", {
						action: "schedule_cancel",
						video_id: "vid123456789",
					})
				).json.error.code,
			).toBe("bad_params");
			expect(
				(
					await make("review", {
						action: "video_get",
						video_id: "vid123456789",
					})
				).json.error.code,
			).toBe("bad_params");
		});

		// covers(command): publish-upload
		test("upload: a review, the approval hash, one upload, a record, and no second upload of the same render", async () => {
			const created = await runJson(["create", project], true);
			expect(created.code).toBe(0);
			output = created.json.project.output_path;
			publishDir = created.json.project.publish_dir;
			mkdirSync(output, { recursive: true });
			writeFileSync(
				join(output, "short.mp4"),
				new Uint8Array(70_000).map((_, i) => i % 251),
			);
			const params = JSON.stringify({
				title: "E2E short",
				description: "Words.",
				tags: ["a", "b"],
				privacy: "private",
				publish_at: "2090-01-02T09:00:00+09:00",
			});

			const text = await run(
				["publish", "review", "Main", "--params", params],
				true,
			);
			expect(text.code, text.stderr).toBe(0);
			expect(text.stdout).toContain("title: E2E short");
			expect(text.stdout).toContain("no problems found");
			const review = await runJson(
				["publish", "review", "Main", "--params", params],
				true,
			);
			const approval: string = review.json.job.result.approval;
			expect(approval).toMatch(/^[0-9a-f]{64}$/);
			expect(review.json.job.result.problems).toEqual([]);

			// no approval, or another one: nothing is sent
			const none = await runJson(
				["publish", "upload", "--skip-stage-check", "Main", "--params", params],
				true,
			);
			expect(none.code).toBe(1);
			expect(none.json.error.code).toBe("approval_required");
			const wrong = await runJson(
				[
					"publish",
					"upload",
					"--skip-stage-check",
					"Main",
					"--approve",
					"0".repeat(64),
					"--params",
					params,
					"--wait",
				],
				true,
			);
			expect(wrong.json.job.status).toBe("failed");
			expect(wrong.json.job.error).toContain("approval_mismatch");
			expect(fake.log.some((l) => l.includes("/upload/"))).toBe(false);

			const sent = await runJson(
				[
					"publish",
					"upload",
					"--skip-stage-check",
					"Main",
					"--approve",
					approval,
					"--params",
					params,
					"--wait",
				],
				true,
			);
			expect(sent.code, JSON.stringify(sent.json)).toBe(0);
			expect(sent.json.job.status).toBe("done");
			expect(sent.json.job.result.record).toMatchObject({
				status: "complete",
				platform: "youtube",
				postId: "vid123456789",
				title: "E2E short",
				publishAt: "2090-01-02T00:00:00.000Z",
			});
			expect(fake.state.ytReceived).toBe(70_000);
			expect((await run(["publish", "records"])).stdout).toContain(
				"2090-01-02T00:00:00.000Z",
			);

			const again = await runJson(
				[
					"publish",
					"upload",
					"--skip-stage-check",
					"Main",
					"--approve",
					approval,
					"--params",
					params,
					"--wait",
				],
				true,
			);
			expect(again.json.job.status).toBe("failed");
			expect(again.json.job.error).toContain("duplicate");
			expect(fake.state.ytSessions).toBe(1);

			const records = await runJson(["publish", "records"]);
			expect(
				records.json.records.map((r: { status: string }) => r.status),
			).toEqual(["complete"]);
			expect((await run(["publish", "records"])).stdout).toContain(
				"https://www.youtube.com/watch?v=vid123456789",
			);
		}, 30_000);

		// covers(command): publish-metrics
		test("metrics: the numbers of a finished publish are read from the service and kept; what a service does not give is named", async () => {
			const id: string = (await runJson(["publish", "records"])).json.records[0]
				.id;
			const text = await run(["publish", "metrics", id], true);
			expect(text.code, text.stderr).toBe(0);
			expect(text.stdout).toContain("views");
			expect(text.stdout).toContain("1234");
			expect(text.stdout).toContain("retentionPercent");
			expect(text.stdout).toContain("not given:");
			expect(text.stdout).toContain("saves");
			const json = await runJson(["publish", "metrics", id], true);
			expect(json.json.job.result.snapshot.values).toMatchObject({
				views: 1234,
				likes: 56,
				comments: 7,
				retentionPercent: 62.5,
			});
			// two fetches are two kept snapshots; the list shows the latest
			const state = (await runJson(["publish", "status"])).json;
			expect(state.metrics[id]).toHaveLength(2);
			const list = await run(["publish", "metrics"]);
			expect(list.stdout).toContain("views 1234");
			// a record that is not there is refused before any request
			const none = await runJson(["publish", "metrics", "pub_nope"], true);
			expect(none.json.job?.status ?? none.json.error?.code).toBeDefined();
		});

		// covers(command): publish-sync
		test("sync (#1674, #1750): every channel is read without a channel name, Instagram within its request bound; failures and stored data stay", async () => {
			const now = Date.now();
			// the numbers a request already carries (#1766)
			fake.catalog.ytTotals = { views: 5000, videos: 9 };
			fake.catalog.igUser = { follows: 77, media: 140 };
			fake.catalog.ytVideos = [
				{
					id: "vidSync000001",
					title: "Synced short",
					publishedAt: new Date(now - 86_400_000).toISOString(),
					privacy: "public",
					views: 321,
					likes: 12,
					comments: 3,
					seconds: 30,
					report: { seconds: 15, percent: 50 },
				},
			];
			fake.catalog.ttVideos = [
				{
					id: "7000000000000000009",
					title: "Synced clip",
					createdAt: Math.floor(now / 1000) - 7200,
					views: 77,
					likes: 7,
					comments: 1,
					shares: 0,
				},
			];
			fake.catalog.igMedia = [
				{
					id: "1790000000001",
					caption: "Synced reel",
					productType: "REELS",
					mediaType: "VIDEO",
					timestamp: new Date(now - 3_600_000).toISOString(),
					likes: 9,
					comments: 2,
					shortcode: "Cabc123XYZ",
					isSharedToFeed: true,
				},
			];
			const graphBefore = () => fake.log.filter((l) => l.includes("/graph/"));
			const before = await runJson(["publish", "sync", "status"]);
			expect(before.code, before.stderr).toBe(0);
			expect(before.json.channels.map((c: { name: string }) => c.name)).toEqual(
				["Main", "Clips", "Reels"],
			);
			// no channel is "manual only" any more; the test daemon's timer is off, and the status line says so for each
			expect(before.json.channels.some((c: object) => "auto" in c)).toBe(false);
			const statusText = (await run(["publish", "sync", "status"])).stdout;
			expect(statusText).not.toContain("manual only");
			expect(statusText.match(/the daemon's timer is off/g)).toHaveLength(3);

			const igBefore = graphBefore().length;
			const all = await runJson(["publish", "sync"]);
			expect(all.code, all.stderr).toBe(0);
			expect(
				all.json.results.map(
					(r: { name: string; status: string; added: number }) => [
						r.name,
						r.status,
						r.added,
					],
				),
			).toEqual([
				["Main", "synced", 1],
				["Clips", "partial", 1],
				["Reels", "synced", 1],
			]);
			// Instagram is read too, with nothing left out of the answer: the list, the followers, the insight groups of the
			// one reel and every account insight (all due on the first read)
			expect(all.json).not.toHaveProperty("manual_only");
			const perReel = INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL;
			const comments = 1; // the comments of the one post that has any (#1771; a press asks them again)
			expect(graphBefore().length - igBefore).toBe(
				2 + perReel + INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS + comments,
			);
			const text = await run(["publish", "sync"]);
			expect(text.stdout).not.toContain("not read:");
			// a connection without the follower scope says what to do about it
			expect(text.stdout).toContain(
				"followers: scope_missing (connect the channel again with it granted)",
			);
			// a press asks the account insights no more the same day: they keep their cadence (about once a day for the daily
			// windows, which also need a closed day, and once a week for the audience)
			expect(graphBefore().length - igBefore).toBe(
				2 +
					perReel +
					INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
					comments +
					(2 + perReel + comments),
			);

			const one = await runJson(["publish", "sync", "Reels"]);
			expect(one.json.results[0]).toMatchObject({
				name: "Reels",
				status: "synced",
				added: 0,
			});
			expect(graphBefore().length - igBefore).toBe(
				2 +
					perReel +
					INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
					comments +
					2 * (2 + perReel + comments),
			);

			const after = (await runJson(["publish", "sync", "status"])).json;
			expect(
				after.channels.every(
					(c: { attemptedAt: string | null }) => c.attemptedAt !== null,
				),
			).toBe(true);
			// the test daemon's timer is off, so no channel has a next time
			expect(
				after.channels.every(
					(c: { nextAutoAt: string | null }) => c.nextAutoAt === null,
				),
			).toBe(true);
			const statusText2 = (await run(["publish", "sync", "status"])).stdout;
			expect(statusText2).toContain("last sync");
			// each channel's own numbers: followers, and what the same request gave
			const counts = (name: string) =>
				after.channels.find((c: { name: string }) => c.name === name)?.counts;
			expect(counts("Main")).toMatchObject({
				followers: 1000,
				totalViews: 5000,
				videoCount: 9,
			});
			expect(counts("Reels")).toMatchObject({
				followers: 321,
				following: 77,
				videoCount: 140,
			});
			// the TikTok channel's follower scope is missing here, so it has no counts
			expect(counts("Clips")).toBeNull();
			expect(statusText2).toContain("followers 1000, videos 9, views 5000");
			expect(statusText2).toContain("followers 321, following 77, videos 140");
			// the tables of a channel are read on request from its own file
			const tables = await runJson(["publish", "sync", "insights", "Reels"]);
			expect(tables.code, tables.stderr).toBe(0);
			expect(Object.keys(tables.json.insights.channel).sort()).toContain(
				"reach_follow_type",
			);
			// no post has a table of #1770; the one post that has comments has its comments block (#1771)
			expect(tables.json.summary.videos).toBe(1);
			const tablesText = (await run(["publish", "sync", "insights", "Reels"]))
				.stdout;
			expect(tablesText).toContain("reach_follow_type");
			expect(tablesText).toContain("since | until | follow_type | value");
			const youtubeTables = await runJson([
				"publish",
				"sync",
				"insights",
				"Main",
			]);
			expect(youtubeTables.json.insights.channel.countries.rows[0][0]).toBe(
				"US",
			);
			expect(
				Object.keys(youtubeTables.json.insights.videos).length,
			).toBeGreaterThan(0);
			expect(
				(await runJson(["publish", "sync", "insights", "Nope"])).json.error
					.code,
			).toBe("no_channel");
			expect(
				(await runJson(["publish", "sync", "insights"])).json.error.code,
			).toBe("usage");
			const missing = await runJson(["publish", "sync", "Nope"]);
			expect(missing.json.error.code).toBe("no_channel");

			// the 지표 read model has the new rows beside the imported ones
			const metrics = (await fetch("http://localhost/api/publishing/metrics", {
				unix: daemon.socket,
			}).then((r) => r.json())) as {
				channel_analysis: { channels: { videos: { title: string }[] }[] };
			};
			const titles = metrics.channel_analysis.channels.flatMap((c) =>
				c.videos.map((v) => v.title),
			);
			expect(titles.sort()).toEqual([
				"Synced clip",
				"Synced reel",
				"Synced short",
			]);
			// the read model has the kept video fields and the channels' counts too
			const reel = (
				metrics as unknown as {
					channel_analysis: {
						channels: { videos: { videoId: string; shortcode?: string }[] }[];
					};
				}
			).channel_analysis.channels
				.flatMap((c) => c.videos)
				.find((v) => v.videoId === "1790000000001");
			expect(reel).toMatchObject({
				shortcode: "Cabc123XYZ",
				isSharedToFeed: true,
			});
		}, 30_000);

		// covers(command): publish-panel
		test("history: every saved edit of the words is one step; restoring is a step; the upload takes the saved words", async () => {
			const set = async (params: object) =>
				runJson(["publish", "copy", "--params", JSON.stringify(params)], true);
			expect((await set({ title: "First" })).json.changed).toBe(true);
			expect((await set({ title: "First" })).json.changed).toBe(false);
			await set({ description: "Words" });
			await set({ tags: ["x", "y"] });
			const history = await runJson(["publish", "history"], true);
			expect(
				history.json.history.map((s: { label: string }) => s.label),
			).toEqual(["제목", "설명", "태그"]);
			const text = await run(["publish", "history"], true);
			expect(text.stdout).toContain("제목");
			const restored = await set({ restore: 0 });
			expect(restored.json.copy.title).toBe("First");
			expect(restored.json.copy.description).toBe("");
			expect(restored.json.history).toHaveLength(4);
			expect((await set({ restore: 99 })).json.error.code).toBe("no_step");
			// the saved words feed the review when no words are given
			const review = await runJson(["publish", "review", "Reels"], true);
			expect(review.json.job.status).toBe("done");
			expect(review.json.job.result.lines.join("\n")).toContain("title: First");
		});

		// covers(command): publish-upload, publish-exposure-check
		test("pinned comment templates (#1867): saved once, a channel picks its variant, the review shows the words, the upload prints them; a missing piece is a problem", async () => {
			const dir = join(root, "pinned-short");
			const inDir = (args: string[]) => {
				const r = cli(daemon.dataDir, ["--project", dir, ...args]);
				return r.then((x) => {
					printed.push(x.stdout, x.stderr);
					return x;
				});
			};
			const created = await inDir(["create", dir, "--json"]);
			expect(created.code, created.stderr).toBe(0);
			const out = (created.json as { project: { output_path: string } }).project
				.output_path;
			mkdirSync(out, { recursive: true });
			// another render than the earlier upload's: the same render is never sent twice to one channel
			writeFileSync(
				join(out, "pinned-short.mp4"),
				new Uint8Array(60_000).map((_, i) => (i * 7) % 251),
			);
			// made-up words and addresses: no real template text is in this repository
			const EN =
				"Made-up first line.\n\n- Project: https://example.test/p\n- Demo: https://example.test/d";
			const KO = "지어낸 첫 줄입니다.\n\n- 프로젝트: https://example.test/p";
			const set = await inDir([
				"publish",
				"pinned",
				"set",
				"demo",
				"--params",
				JSON.stringify({ variants: { en: EN, ko: KO } }),
			]);
			expect(set.code, set.stderr).toBe(0);
			expect(set.stdout).toContain("saved the pinned comment template demo");
			const listed = await inDir(["publish", "pinned"]);
			expect(listed.stdout).toContain(
				"demo\n  en:\n    Made-up first line.\n    \n    - Project: https://example.test/p",
			);
			expect(listed.stdout).toContain("  ko:\n    지어낸 첫 줄입니다.");
			const replaced = await inDir([
				"publish",
				"pinned",
				"set",
				"demo",
				"--params",
				JSON.stringify({ variants: { en: EN, ko: KO } }),
			]);
			expect(replaced.stdout).toContain(
				"replaced the pinned comment template demo",
			);
			// a wrong name, a wrong variant key and stray params are refused, nothing is saved
			for (const args of [
				["set", "bad name", "--params", '{"variants":{"en":"x"}}'],
				["set", "other", "--params", '{"variants":{"EN":"x"}}'],
				["set", "other", "--params", '{"variants":{"en":"x"},"extra":1}'],
				["set", "other"],
				["remove"],
				["nope"],
			]) {
				const bad = await inDir(["publish", "pinned", ...args, "--json"]);
				expect(bad.code, args.join(" ")).toBe(1);
			}
			expect((await inDir(["publish", "pinned", "--json"])).json).toMatchObject(
				{
					templates: [{ name: "demo" }],
				},
			);

			// the channel's settings: no variant yet; set; a wrong field is refused; own text only for a saved template
			expect((await inDir(["publish", "defaults", "Main"])).stdout).toContain(
				"pinned_variant: (none",
			);
			const main = await inDir([
				"publish",
				"defaults",
				"Main",
				"--params",
				'{"pinned_variant":"en"}',
			]);
			expect(main.code, main.stderr).toBe(0);
			expect(main.stdout).toContain("pinned_variant: en");
			for (const patch of [
				'{"pinned_variant":"EN"}',
				'{"privacy_status":"open"}',
				'{"unknown":1}',
				'{"pinned_overrides":{"missing":"x"}}',
			]) {
				const bad = await inDir([
					"publish",
					"defaults",
					"Main",
					"--params",
					patch,
					"--json",
				]);
				expect(bad.code, patch).toBe(1);
				expect((bad.json as { error: { code: string } }).error.code).toBe(
					"bad_params",
				);
			}
			const reels = await inDir([
				"publish",
				"defaults",
				"Reels",
				"--params",
				JSON.stringify({
					pinned_variant: "ko",
					pinned_overrides: { demo: "Only on the reels channel." },
				}),
			]);
			expect(reels.stdout).toContain("Only on the reels channel.");
			// the earlier settings of the channel are kept (the list shows them; the common words were never set here)
			expect(
				(await inDir(["publish", "defaults", "Main", "--json"])).json,
			).toMatchObject({
				channel: { name: "Main" },
				defaults: { pinnedVariant: "en" },
			});

			const never = await inDir(["publish", "exposure", "Reels"]);
			expect(never.code, never.stderr).toBe(0);
			expect(never.stdout).toContain("last looked at: never");
			expect(never.stdout).toContain("Sharing and reuse > Website embeds");
			const looked = await inDir([
				"publish",
				"exposure",
				"Reels",
				"done",
				"--json",
			]);
			expect(looked.json).toMatchObject({
				channel: { platform: "instagram", name: "Reels" },
				checked_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			});
			expect(
				(await inDir(["publish", "exposure", "Reels"])).stdout,
			).not.toContain("never");
			expect((await inDir(["publish", "exposure", "Main"])).stdout).toContain(
				"no exposure check for youtube",
			);
			for (const args of [["Main", "done"], ["Reels", "nope"], []]) {
				const bad = await inDir(["publish", "exposure", ...args, "--json"]);
				expect(bad.code, args.join(" ")).toBe(1);
			}

			// the video names the template (saved in the copy, one history step with its own label); a name that is not saved is refused
			const copy = await inDir([
				"publish",
				"copy",
				"--params",
				JSON.stringify({ title: "Pinned short", pinned_template: "demo" }),
			]);
			expect(copy.code, copy.stderr).toBe(0);
			expect(copy.stdout).toContain("pinned_template: demo");
			const missing = await inDir([
				"publish",
				"copy",
				"--params",
				'{"pinned_template":"nope"}',
				"--json",
			]);
			expect((missing.json as { error: { code: string } }).error.code).toBe(
				"no_template",
			);
			const history = await inDir(["publish", "history", "--json"]);
			expect(
				(history.json as { history: { label: string }[] }).history.map(
					(h) => h.label,
				),
			).toEqual(["제목, 고정 댓글 템플릿"]);

			// the review shows the words of the channel's variant, one line each, and says the person posts and pins them by hand
			const reviewMain = await inDir(["publish", "review", "Main"]);
			expect(reviewMain.code, reviewMain.stderr).toBe(0);
			expect(reviewMain.stdout).toContain(
				'pinned comment (template "demo", variant "en"; not sent: the services cannot pin a comment through their APIs, so post it and pin it by hand after the upload):\n  Made-up first line.\n  \n  - Project: https://example.test/p\n  - Demo: https://example.test/d',
			);
			expect(reviewMain.stdout).toContain("no problems found");
			const reviewReels = await inDir(["publish", "review", "Reels"]);
			expect(reviewReels.stdout).toContain(
				'pinned comment (template "demo", this channel\'s own text;',
			);
			expect(reviewReels.stdout).toContain("  Only on the reels channel.");

			// the pinned comment is not part of the approval: the same hash with the template, without it and with words of the video's own
			const hashOf = async (params: object, channel = "Main") =>
				(
					(
						await inDir([
							"publish",
							"review",
							channel,
							"--params",
							JSON.stringify(params),
							"--json",
						])
					).json as { job: { result: { approval: string } } }
				).job.result.approval;
			const approval = await hashOf({});
			expect(await hashOf({ pinned_template: "" })).toBe(approval);
			expect(await hashOf({ pinned_comment: "Written by hand." })).toBe(
				approval,
			);
			// words written for the video win over the template
			const written = await inDir([
				"publish",
				"review",
				"Main",
				"--params",
				'{"pinned_comment":"Written by hand."}',
			]);
			expect(written.stdout).toContain(
				'pinned comment (written for this video; the template "demo" is not used;',
			);
			expect(written.stdout).toContain("  Written by hand.");
			expect(written.stdout).not.toContain("Made-up first line.");

			// a variant the template does not have: a problem, no other variant stands in, and the upload sends nothing
			await inDir([
				"publish",
				"defaults",
				"Main",
				"--params",
				'{"pinned_variant":"fr"}',
			]);
			const blocked = await inDir(["publish", "review", "Main"]);
			expect(blocked.stdout).toContain(
				"problems (fix these before approving):",
			);
			expect(blocked.stdout).toContain('has no "fr" variant');
			expect(blocked.stdout).not.toContain("Made-up first line.");
			const refused = await inDir([
				"publish",
				"upload",
				"--skip-stage-check",
				"Main",
				"--approve",
				approval,
				"--wait",
				"--json",
			]);
			expect(
				(refused.json as { job: { status: string; error: string } }).job.status,
			).toBe("failed");
			expect((refused.json as { job: { error: string } }).job.error).toContain(
				"not sent:",
			);
			const sessionsBefore = fake.state.ytSessions;
			// a channel with no variant at all is a problem too
			await inDir([
				"publish",
				"defaults",
				"Main",
				"--params",
				'{"pinned_variant":null}',
			]);
			expect((await inDir(["publish", "review", "Main"])).stdout).toContain(
				"has no pinned comment variant",
			);
			await inDir([
				"publish",
				"defaults",
				"Main",
				"--params",
				'{"pinned_variant":"en"}',
			]);

			// the upload: once, with the approval of the review, and it prints the words to post and pin
			const sent = await inDir([
				"publish",
				"upload",
				"--skip-stage-check",
				"Main",
				"--approve",
				approval,
				"--wait",
			]);
			expect(sent.code, sent.stdout + sent.stderr).toBe(0);
			expect(sent.stdout).toContain("publish.upload done");
			expect(sent.stdout).toContain(
				"pinned comment for Main (youtube): post it under the video and pin it by hand, the service cannot do it through its API\n  Made-up first line.\n  \n  - Project: https://example.test/p\n  - Demo: https://example.test/d",
			);
			expect(fake.state.ytSessions).toBe(sessionsBefore + 1);

			// removing the template takes the channel's own text with it; the saved words still name it and say so in the review
			const removed = await inDir(["publish", "pinned", "remove", "demo"]);
			expect(removed.stdout).toContain(
				"removed the pinned comment template demo",
			);
			expect(removed.stdout).toContain(
				"1 channel(s) lost their own text for it",
			);
			expect(removed.stdout).toContain("1 project(s) still name it");
			expect((await inDir(["publish", "review", "Reels"])).stdout).toContain(
				"does not exist",
			);
			expect(
				(await inDir(["publish", "defaults", "Reels", "--json"])).json,
			).toMatchObject({
				defaults: { pinnedVariant: "ko" },
			});
			expect(
				(
					(await inDir(["publish", "defaults", "Reels", "--json"])).json as {
						defaults: { pinnedOverrides?: unknown };
					}
				).defaults.pinnedOverrides,
			).toBeUndefined();
			expect(
				(await inDir(["publish", "pinned", "remove", "demo", "--json"])).code,
			).toBe(1);
			// leave the channels as the later tests found them
			await inDir(["publish", "copy", "--params", '{"pinned_template":""}']);
			for (const c of ["Main", "Reels"])
				await inDir([
					"publish",
					"defaults",
					c,
					"--params",
					'{"pinned_variant":null}',
				]);
		}, 60_000);

		// covers(command): publish-drive
		test("Google Drive (#1591): connect through the one-time server, the review names the path, disconnect keeps the other connections", async () => {
			const before = await runJson(["publish", "drive", "status"]);
			expect(before.code, before.stderr).toBe(0);
			expect(before.json.drive).toMatchObject({
				connected: false,
				configured: true,
				folder: "Fishcut 게시",
			});
			const direct = await runJson(["publish", "review", "Reels"], true);
			expect(direct.json.job.result.delivery).toBe("direct");
			expect(direct.json.job.result.direct_limit_seconds).toBe(50);
			expect(direct.json.job.result.lines.join("\n")).toContain(
				"direct to Instagram",
			);

			const c = await runJson(["publish", "connect", "drive"]);
			expect(c.code, c.stderr).toBe(0);
			expect(c.json.connection.platform).toBe("drive");
			expect(c.json.connection.authorizeUrl).toContain(
				`${fake.url}/drive-auth`,
			);
			await browse(c.json.connection.authorizeUrl);
			let connected = false;
			for (let i = 0; i < 100 && !connected; i++) {
				connected = (await runJson(["publish", "drive", "status"])).json.drive
					.connected;
				if (!connected) await Bun.sleep(50);
			}
			expect(connected).toBe(true);
			const status = await run(["publish", "status"]);
			expect(status.stdout).toContain(
				"google drive: connected (me@example.com)",
			);

			const through = await runJson(["publish", "review", "Reels"], true);
			expect(through.json.job.result.delivery).toBe("drive");
			expect(through.json.job.result.approval).not.toBe(
				direct.json.job.result.approval,
			);
			expect(through.json.job.result.lines.join("\n")).toContain(
				"through Google Drive",
			);
			const key = Bun.spawnSync(
				[
					"security",
					"find-generic-password",
					"-s",
					SERVICE,
					"-a",
					"fishcut-drive-token",
				],
				{ stdout: "ignore", stderr: "ignore" },
			);
			expect(key.exitCode).toBe(0);

			const off = await runJson(["publish", "drive", "disconnect"]);
			expect(off.code, off.stderr).toBe(0);
			expect(off.json.disconnected).toBe(true);
			expect(
				(await runJson(["publish", "drive", "status"])).json.drive.connected,
			).toBe(false);
			expect(fake.state.revoked).not.toContain("drive");
			// the channels stay connected
			const channels = (await runJson(["publish", "channels"])).json.channels;
			expect(channels.every((x: { connected: boolean }) => x.connected)).toBe(
				true,
			);
		}, 60_000);

		// covers(command): publish-schedule
		test("schedule: --at keeps the approved upload, the daemon sends it at the time, a canceled or changed one is not sent", async () => {
			mkdirSync(join(project, "exports"), { recursive: true });
			const write = (name: string, byte: number) =>
				writeFileSync(
					join(project, "exports", name),
					new Uint8Array(40_000).map((_, i) => (i + byte) % 251),
				);
			const wordsOf = (title: string) =>
				JSON.stringify({ title, description: "Later." });
			const reviewOf = async (file: string, title: string) =>
				(
					await runJson(
						[
							"publish",
							"review",
							"Main",
							"--file",
							`exports/${file}`,
							"--params",
							wordsOf(title),
						],
						true,
					)
				).json.job.result.approval as string;
			const upload = (
				approval: string,
				file: string,
				title: string,
				at: string,
				more: string[] = [],
			) =>
				runJson(
					[
						"publish",
						"upload",
						"--skip-stage-check",
						"Main",
						"--approve",
						approval,
						"--file",
						`exports/${file}`,
						"--params",
						wordsOf(title),
						"--at",
						at,
						...more,
					],
					true,
				);
			const inSeconds = (s: number) =>
				new Date(Date.now() + s * 1000).toISOString();
			const sessionsBefore = fake.state.ytSessions;
			write("sched-a.mp4", 1);
			write("sched-b.mp4", 2);
			write("sched-c.mp4", 3);
			const a = await reviewOf("sched-a.mp4", "Scheduled A");
			const b = await reviewOf("sched-b.mp4", "Scheduled B");
			const c = await reviewOf("sched-c.mp4", "Scheduled C");

			// refused now: a wrong hash, a time that is not ahead, a text that is no time, --wait or --at where they do not belong
			const wrong = await upload(
				"0".repeat(64),
				"sched-a.mp4",
				"Scheduled A",
				inSeconds(60),
			);
			expect(wrong.code).toBe(1);
			expect(wrong.json.error.code).toBe("approval_mismatch");
			const past = await upload(
				a,
				"sched-a.mp4",
				"Scheduled A",
				"2020-01-01T00:00:00Z",
			);
			expect(past.json.error.code).toBe("bad_params");
			const text = await upload(
				a,
				"sched-a.mp4",
				"Scheduled A",
				"tomorrow morning",
			);
			expect(text.json.error.code).toBe("bad_params");
			const both = await upload(
				a,
				"sched-a.mp4",
				"Scheduled A",
				inSeconds(60),
				["--wait"],
			);
			expect(both.json.error.code).toBe("usage");
			const onReview = await runJson(
				["publish", "review", "Main", "--at", inSeconds(60)],
				true,
			);
			expect(onReview.json.error.code).toBe("usage");
			expect((await runJson(["publish", "schedule"])).json.schedules).toEqual(
				[],
			);

			// kept: one for a few seconds ahead, one far ahead (canceled below), one that will be changed
			const sent = await upload(a, "sched-a.mp4", "Scheduled A", inSeconds(4));
			expect(sent.code, JSON.stringify(sent.json)).toBe(0);
			expect(sent.json.schedule).toMatchObject({
				status: "scheduled",
				platform: "youtube",
				title: "Scheduled A",
			});
			const later = await upload(
				b,
				"sched-b.mp4",
				"Scheduled B",
				inSeconds(3600),
			);
			const changed = await upload(
				c,
				"sched-c.mp4",
				"Scheduled C",
				inSeconds(6),
			);
			expect(later.code, JSON.stringify(later.json)).toBe(0);
			expect(changed.code, JSON.stringify(changed.json)).toBe(0);
			const human = await upload(
				a,
				"sched-a.mp4",
				"Scheduled A",
				inSeconds(60),
			);
			expect(human.json.error.code).toBe("already_scheduled");

			// nothing was sent now, and the Mac is held awake with `-i -w <daemon pid>`
			expect(fake.state.ytSessions).toBe(sessionsBefore);
			const listing = await run(["publish", "schedule", "list"]);
			expect(listing.stdout).toContain("Scheduled A");
			expect(listing.stdout).toContain("scheduled");
			expect(listing.stdout).toContain("held awake");
			await expectSleepHold(daemon.pid);
			expect(
				(await runJson(["publish", "schedule", "list"])).json.sleep_hold,
			).toBe(true);

			// canceled: never sent; the file of C changes after its approval: refused at the time, nothing sent
			const canceled = await runJson([
				"publish",
				"schedule",
				"cancel",
				later.json.schedule.id,
			]);
			expect(canceled.json.schedule.status).toBe("canceled");
			expect(
				(await runJson(["publish", "schedule", "cancel", "sch_nope"])).json
					.error.code,
			).toBe("no_schedule");
			write("sched-c.mp4", 99);

			const rows = async () =>
				(await runJson(["publish", "schedule", "list"])).json.schedules as {
					id: string;
					status: string;
					recordId?: string;
					error?: { code: string };
				}[];
			const row = async (id: string) => (await rows()).find((r) => r.id === id);
			for (let i = 0; i < 200; i++) {
				const done = (await rows()).filter(
					(r) => r.status !== "scheduled" && r.status !== "firing",
				);
				if (done.length === 3) break;
				await Bun.sleep(100);
			}
			const sentRow = await row(sent.json.schedule.id);
			expect(sentRow?.status).toBe("sent");
			expect((await row(changed.json.schedule.id))?.status).toBe("refused");
			expect((await row(changed.json.schedule.id))?.error?.code).toBe(
				"approval_mismatch",
			);
			expect((await row(later.json.schedule.id))?.status).toBe("canceled");

			// one upload reached the service (A); the record is the schedule's recordId and shows in `publish records`
			expect(fake.state.ytSessions).toBe(sessionsBefore + 1);
			const records = (await runJson(["publish", "records"])).json.records as {
				id: string;
				title: string;
				status: string;
			}[];
			expect(records.find((r) => r.id === sentRow?.recordId)).toMatchObject({
				title: "Scheduled A",
				status: "complete",
			});
			const shown = await run(["publish", "records"]);
			expect(shown.stdout).toContain("Scheduled A");
			expect(shown.stdout).toContain("refused");
			// and A is not sent a second time by a later tick
			await Bun.sleep(500);
			expect(fake.state.ytSessions).toBe(sessionsBefore + 1);
		}, 60_000);

		test("an outside --file is staged in the daemon result folder, pinned across restart and sent once", async () => {
			const source = join(root, "sched-e.mp4");
			writeFileSync(
				source,
				new Uint8Array(30_000).map((_, i) => (i + 5) % 251),
			);
			const words = JSON.stringify({
				title: "After restart",
				description: "Later.",
			});
			const review = await runJson(
				["publish", "review", "Main", "--file", source, "--params", words],
				true,
			);
			const kept = await runJson(
				[
					"publish",
					"upload",
					"--skip-stage-check",
					"Main",
					"--approve",
					review.json.job.result.approval,
					"--file",
					source,
					"--params",
					words,
					"--at",
					new Date(Date.now() + 8000).toISOString(),
				],
				true,
			);
			expect(kept.code, JSON.stringify(kept.json)).toBe(0);
			expect(kept.json.schedule.params.result_file).toEqual({
				folder: "publish",
				name: "sched-e.mp4",
			});
			expect(kept.json.schedule.params.file).toBeUndefined();
			const copy = realpathSync(join(publishDir, "sched-e.mp4"));
			expect(review.json.imported).toMatchObject({ to: copy, reused: false });
			expect(kept.json.imported).toMatchObject({ to: copy, reused: true });
			expect(readFileSync(copy)).toEqual(readFileSync(source));
			expect(existsSync(join(project, "exports", "sched-e.mp4"))).toBe(false);
			writeFileSync(source, "the outside file changed after scheduling");
			writeFileSync(
				join(output, "sched-e.mp4"),
				"another render with the same name",
			);
			const before = fake.state.ytSessions;
			const oldPid = daemon.pid;
			await daemon.stop();
			daemon = await startDaemon(root, daemonEnv());
			expect(daemon.pid).not.toBe(oldPid);
			// Check while the restarted daemon is still holding for this pending upload.
			await expectSleepHold(daemon.pid);
			const rows = async () =>
				(await runJson(["publish", "schedule", "list"])).json.schedules as {
					id: string;
					status: string;
					recordId?: string;
				}[];
			expect(
				(await rows()).find((r) => r.id === kept.json.schedule.id)?.status,
			).toMatch(/scheduled|sent/);
			let row: { status: string; recordId?: string } | undefined;
			for (let i = 0; i < 300 && row?.status !== "sent"; i++) {
				row = (await rows()).find((r) => r.id === kept.json.schedule.id);
				await Bun.sleep(100);
			}
			expect(row?.status).toBe("sent");
			expect(fake.state.ytSessions).toBe(before + 1);

			const records = (await runJson(["publish", "records"])).json.records as {
				id: string;
				title: string;
			}[];
			expect(records.find((r) => r.id === row?.recordId)?.title).toBe(
				"After restart",
			);
		}, 60_000);

		const reviewAndScheduleExistingExport = async (
			location: "flat" | "project",
		) => {
			const local = location === "project";
			const env: Record<string, string> = local
				? {
						FISHCUT_OUTPUT_DIR: "",
						FISHCUT_EXIT_WITH_PID: "",
					}
				: { FISHCUT_OUTPUT_DIR: join(root, "results") };
			if (local) {
				await daemon.stop();
				daemon = await startDaemon(root, { ...daemonEnv(), ...env });
			}
			const upgraded = join(root, local ? "custom-upgrade" : "upgrade");
			const run = (...args: string[]) =>
				cli(daemon.dataDir, ["--project", upgraded, ...args, "--json"], {
					env,
				});
			const created = await run("create", upgraded);
			expect(created.code, created.stderr).toBe(0);
			const oldFolder = local
				? join(upgraded, "exports")
				: join(root, "results", "upgrade");
			mkdirSync(oldFolder, { recursive: true });
			const stage = (...args: string[]) =>
				Bun.spawnSync(
					[
						process.execPath,
						CLI_MAIN,
						"stage",
						...args,
						"--project",
						upgraded,
						"--json",
					],
					{
						env: { ...process.env, ...env },
					},
				);
			writeFileSync(join(upgraded, "visual.md"), "fixture visual review");
			expect(
				stage("done", "visual_check", "--evidence", "visual.md").exitCode,
			).toBe(0);
			expect(
				stage("approve", "draft_approval", "--quote", "fixture approved")
					.exitCode,
			).toBe(0);
			const check = () => stage("check", "--for", "publish.upload");
			expect(check().exitCode).toBe(2);
			const old = join(realpathSync(oldFolder), "video.mp4");
			const recordedPath = local ? "exports/video.mp4" : old;
			const oldBytes = Buffer.alloc(32_001, local ? 9 : 7);
			writeFileSync(old, oldBytes);
			mkdirSync(join(upgraded, ".fishcut"), { recursive: true });
			writeFileSync(
				join(upgraded, EXPORT_RECORDS),
				`${JSON.stringify({
					job_id: "job_completed",
					path: recordedPath,
					bytes: oldBytes.length,
					revision: 0,
					document_hash: "a".repeat(64),
					created_at: new Date().toISOString(),
				})}\n`,
			);
			writeFileSync(join(oldFolder, "unrecorded.mp4"), "unrecorded file");
			expect(check().exitCode).toBe(0);
			const words = [
				"--params",
				JSON.stringify({ title: "Upgrade render", description: "Later." }),
			];
			const review = await run("publish", "review", "Main", ...words);
			expect(review.json.job.result.file).toMatchObject({
				name: "video.mp4",
				bytes: oldBytes.length,
				sha256: new Bun.CryptoHasher("sha256").update(oldBytes).digest("hex"),
			});
			const later = (ms: number) => new Date(Date.now() + ms).toISOString();
			const draft = await run(
				"publish",
				"upload",
				"Main",
				...words,
				"--approve",
				review.json.job.result.approval,
				"--at",
				later(6_000),
			);
			expect(draft.code, draft.stdout + draft.stderr).toBe(0);
			expect(draft.json.schedule.params.file).toBe(recordedPath);
			// With no output override the daemon reports the user's Movies folder. Keep all test writes in this fixture.
			const selectedFolder = local
				? join(upgraded, "media")
				: created.json.project.output_path;
			mkdirSync(selectedFolder, { recursive: true });
			const current = join(selectedFolder, "video.mp4");
			writeFileSync(current, Buffer.alloc(33_001, 8));
			const selected = await run(
				"publish",
				"review",
				"Main",
				"--file",
				current,
				...words,
			);
			expect(selected.json.job.result.file.bytes).toBe(33_001);
			const selectedSchedule = await run(
				"publish",
				"upload",
				"--skip-stage-check",
				"Main",
				"--file",
				current,
				...words,
				"--approve",
				selected.json.job.result.approval,
				"--at",
				later(60_000),
			);
			if (local)
				expect(selectedSchedule.json.schedule.params.file).toBe(
					"media/video.mp4",
				);
			else
				expect(selectedSchedule.json.schedule.params.result_file).toEqual({
					folder: "renders",
					name: "video.mp4",
				});
			expect(
				(
					await run(
						"publish",
						"schedule",
						"cancel",
						selectedSchedule.json.schedule.id,
					)
				).json.schedule.status,
			).toBe("canceled");
			const id = draft.json.schedule.id;
			let status = "scheduled";
			for (
				let i = 0;
				i < 100 && (status === "scheduled" || status === "firing");
				i++
			) {
				await Bun.sleep(100);
				const list = await run("publish", "schedule", "list");
				status = list.json.schedules.find(
					(row: { id: string }) => row.id === id,
				).status;
			}
			expect(status).toBe("sent");
			expect(readFileSync(old)).toEqual(oldBytes);
		};

		test.each(["flat", "project"] as const)(
			"stage, review and scheduled upload keep the recorded %s render across an upgrade",
			async (location) => {
				try {
					await reviewAndScheduleExistingExport(location);
				} finally {
					if (location === "project") {
						await daemon.stop();
						daemon = await startDaemon(root, daemonEnv());
					}
				}
			},
			40_000,
		);

		test("disconnect revokes at the service, deletes the token and removes the channel", async () => {
			const out = await runJson(["publish", "disconnect", "Clips"]);
			expect(out.code, out.stderr).toBe(0);
			expect(out.json.revoked).toBe(true);
			expect(fake.state.revoked).toEqual(["tiktok"]);
			const channels = (await runJson(["publish", "channels"])).json.channels;
			expect(channels.map((c: { name: string }) => c.name).sort()).toEqual([
				"Main",
				"Reels",
			]);
			// the channel's stored data is preserved, not deleted (#1769): the answer says what and until when (TikTok: 30 days)
			expect(out.json.preserved.videos).toBeGreaterThan(0);
			const until = Date.parse(out.json.preserved.until) - Date.now();
			expect(until).toBeGreaterThan(29.9 * 86_400_000);
			expect(until).toBeLessThan(30.1 * 86_400_000);
		});

		test("the same account connected again takes the preserved data back; publish restore fills in from a saved copy (#1769)", async () => {
			// biome-ignore lint/suspicious/noExplicitAny: answers of the daemon, read by the test
			const socketGet = async (path: string): Promise<any> =>
				(
					await fetch(`http://localhost${path}`, { unix: daemon.socket })
				).json();
			const preservedDir = join(daemon.dataDir, "publishing", "preserved");
			const preservedFiles = () =>
				existsSync(preservedDir) ? readdirSync(preservedDir) : [];
			const connectClips = async () => {
				const c = await runJson([
					"publish",
					"connect",
					"tiktok",
					"--name",
					"Clips",
				]);
				await browse(c.json.connection.authorizeUrl);
				for (let i = 0; i < 100; i++) {
					const s = (
						await socketGet(
							`/api/publishing/connections/${c.json.connection.id}`,
						)
					).connection;
					if (s.status !== "waiting") return s;
					await Bun.sleep(50);
				}
				throw new Error("the connection did not finish");
			};

			// the disconnect of the test before left one file under the TikTok account; no reader shows it
			expect(preservedFiles()).toHaveLength(1);
			const kept = JSON.parse(
				readFileSync(join(preservedDir, preservedFiles()[0] as string), "utf8"),
			);
			expect(kept.platform).toBe("tiktok");
			const videos = kept.analysis.videos.length;
			expect(videos).toBeGreaterThan(0);
			expect(
				JSON.stringify(await socketGet("/api/publishing/metrics")),
			).not.toContain(kept.channelId);

			// the same account again: a new channel id, and the preserved data is on it
			const back = await connectClips();
			expect(back.status).toBe("connected");
			expect(back.channel.id).not.toBe(kept.channelId);
			expect(back.channel.attached.videos).toBe(videos);
			expect(preservedFiles()).toEqual([]);
			const reading = await socketGet(
				`/api/publishing/metrics/channels/${back.channel.id}`,
			);
			expect(reading.channel_analysis.channels[0].videos).toHaveLength(videos);

			// the copy a person would have saved from the screen's data, with one record the analysis does not have
			const copy = await socketGet("/api/publishing/metrics");
			copy.records.push({
				recordId: "pub_e2e_restored",
				channelId: back.channel.id,
				platform: "tiktok",
				title: "Restored post",
				privacy: "public",
				postId: "e2e-post",
				status: "complete",
				publishedAt: "2026-11-20T00:00:00.000Z",
				latest: null,
				observations: [],
				retention: { points: [], gaps: [] },
			});
			writeFileSync(join(root, "copy.json"), JSON.stringify(copy));

			// disconnect, in words
			const words = await run(["publish", "disconnect", "Clips"]);
			expect(words.code, words.stderr).toBe(0);
			expect(words.stdout).toContain("preserved until");
			// the time is this computer's own, with its offset (not the UTC text the daemon answers with)
			expect(words.stdout).toMatch(
				/preserved until \d{4}-\d{2}-\d{2} \d{2}:\d{2} [+-]\d{2}:\d{2} \(/,
			);
			expect(words.stdout).toContain(
				"connecting the same account again attaches them",
			);
			expect(preservedFiles()).toHaveLength(1);

			// the preserved file is gone (its time ran out, say), and the account is connected again: nothing to attach
			rmSync(join(preservedDir, preservedFiles()[0] as string));
			const bare = await connectClips();
			expect(bare.channel.attached).toBeUndefined();
			const empty = await socketGet(
				`/api/publishing/metrics/channels/${bare.channel.id}`,
			);
			expect(empty.channel_analysis.channels).toEqual([]);

			// publish restore: the usage, a missing file, the dry run, the real run, a second run
			const usage = await runJson(["publish", "restore", "Clips"]);
			expect(usage.code).not.toBe(0);
			expect(usage.json.error.code).toBe("usage");
			const missing = await runJson([
				"publish",
				"restore",
				"Clips",
				"--file",
				join(root, "nope.json"),
				"--from",
				back.channel.id,
			]);
			expect(missing.code).not.toBe(0);
			expect(missing.json.error.code).toBe("bad_params");
			const args = [
				"publish",
				"restore",
				"Clips",
				"--file",
				"copy.json",
				"--from",
				back.channel.id,
			];
			const dry = await cli(daemon.dataDir, [...args, "--dry-run", "--json"], {
				cwd: root,
			});
			expect(dry.code, dry.stderr).toBe(0);
			expect(dry.json).toMatchObject({
				dry_run: true,
				videos: { matched: 0, added: videos },
				records: { restored: 1, skipped: 0 },
			});
			expect(
				(await socketGet(`/api/publishing/metrics/channels/${bare.channel.id}`))
					.records,
			).toEqual([]);
			const real = await cli(daemon.dataDir, [...args, "--json"], {
				cwd: root,
			});
			expect(real.json).toMatchObject({
				dry_run: false,
				videos: { matched: 0, added: videos },
				records: { restored: 1, skipped: 0 },
			});
			const text = await cli(daemon.dataDir, args, { cwd: root });
			expect(text.stdout).toContain("restored into");
			expect(text.stdout).toContain(`videos: ${videos} matched, 0 added`);
			expect(text.stdout).toContain("1 skipped (already there)");
			const records = (await runJson(["publish", "records"])).json.records as {
				id: string;
				channelId: string;
			}[];
			expect(records.find((r) => r.id === "pub_e2e_restored")?.channelId).toBe(
				bare.channel.id,
			);
			// another account is refused unless the person says so: Main is a YouTube channel, so even that is refused
			const wrong = await runJson([
				"publish",
				"restore",
				"Main",
				"--file",
				join(root, "copy.json"),
				"--from",
				back.channel.id,
				"--params",
				'{"other_account":true}',
			]);
			expect(wrong.code).not.toBe(0);
			expect(wrong.json.error.code).toBe("platform_mismatch");

			// leave the channels as the next tests expect them
			const last = await runJson(["publish", "disconnect", "Clips"]);
			expect(last.code, last.stderr).toBe(0);
			expect(
				(await runJson(["publish", "channels"])).json.channels
					.map((c: { name: string }) => c.name)
					.sort(),
			).toEqual(["Main", "Reels"]);
		}, 60_000);

		test("a replayed window cookie cannot bind or remove a connection token; the person's browser still can", async () => {
			// a window session the way a browser gets one: the launch address from the socket, the cookie it sets
			const web = await cli(daemon.dataDir, [
				"web-url",
				"--json",
				"--no-start",
			]);
			const launched = await fetch(web.json.url, { redirect: "manual" });
			expect(launched.status).toBe(303);
			const cookie = (launched.headers.get("set-cookie") ?? "").split(";")[0];
			expect(cookie).toMatch(/^fishcut_session_\d+=[0-9a-f]{64}$/);
			// another client on 127.0.0.1 replays it, with the Host and Origin a browser of this port would send
			const replay = async (path: string, body?: unknown) => {
				const r = await fetch(`${daemon.url}${path}`, {
					method: body === undefined ? "GET" : "POST",
					headers: {
						cookie: cookie as string,
						host: `127.0.0.1:${daemon.port}`,
						origin: `http://127.0.0.1:${daemon.port}`,
						"content-type": "application/json",
					},
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				});
				const text = await r.text();
				printed.push(text);
				return { status: r.status, text, json: JSON.parse(text) };
			};
			const names = async () =>
				(await runJson(["publish", "channels"])).json.channels
					.map((c: { name: string }) => c.name)
					.sort();
			const revokedBefore = [...fake.state.revoked];
			const channelsBefore = await names();

			fake.state.ytDescription = "For developers building video tools";
			const deniedProfile = await replay(
				"/api/publishing/channels/Main/profile",
				{},
			);
			expect(deniedProfile.status).toBe(403);
			expect(deniedProfile.json.error.code).toBe("socket_only");
			const profile = await runJson(["publish", "profile", "Main"]);
			expect(profile.code, profile.stderr).toBe(0);
			expect(profile.json.channels[0].profile.description).toBe(
				fake.state.ytDescription,
			);

			// disconnect: refused on the port, with the exact command; nothing revoked, nothing removed
			const off = await replay("/api/publishing/channels/Main/disconnect", {});
			expect(off.status).toBe(403);
			expect(off.json.error.code).toBe("socket_only");
			expect(off.json.error.message).toContain(
				"./fishcut publish disconnect Main",
			);
			expect(fake.state.revoked).toEqual(revokedBefore);
			expect(await names()).toEqual(channelsBefore);
			// Google Drive's disconnect is refused on the port the same way (#1591)
			const driveOff = await replay("/api/publishing/drive/disconnect", {});
			expect(driveOff.status).toBe(403);
			expect(driveOff.json.error.code).toBe("socket_only");
			expect(driveOff.json.error.message).toContain("publish drive disconnect");

			// connect: the daemon opens the sign-in in the browser; the answer holds neither the address nor its state
			const opened = browser.opened().length;
			const yt = await replay("/api/publishing/connect", {
				platform: "youtube",
			});
			expect(yt.status, yt.text).toBe(200);
			expect(yt.json.opened).toBe(true);
			expect(yt.json.connection.authorizeUrl).toBeUndefined();
			const ytAddress = await browser.next(opened);
			const ytState = new URL(ytAddress).searchParams.get("state") ?? "";
			expect(ytState.length).toBeGreaterThan(20);
			expect(yt.text).not.toContain(ytState);
			const ytPoll = await replay(
				`/api/publishing/connections/${yt.json.connection.id}`,
			);
			expect(ytPoll.json.connection.status).toBe("waiting");
			expect(ytPoll.text).not.toContain(ytState);
			// the socket still answers with the address (the CLI prints it)
			const bySocket = await runJson([
				"publish",
				"connect",
				"tiktok",
				"--name",
				"Clips",
			]);
			expect(bySocket.json.connection.authorizeUrl).toContain("state=");
			// the person's browser (the address the daemon opened) finishes it
			await browse(ytAddress);
			let status = "waiting";
			for (let i = 0; i < 100 && status === "waiting"; i++) {
				status = (
					await replay(`/api/publishing/connections/${yt.json.connection.id}`)
				).json.connection.status;
				if (status === "waiting") await Bun.sleep(50);
			}
			expect(status).toBe("connected");

			// Instagram: a guessed state or a bare token is refused and the connection keeps waiting
			const ig = await replay("/api/publishing/connect", {
				platform: "instagram",
			});
			expect(ig.status, ig.text).toBe(200);
			expect(ig.json.connection.authorizeUrl).toBeUndefined();
			const igAddress = await browser.next(opened + 1);
			const igState = new URL(igAddress).searchParams.get("state") ?? "";
			expect(ig.text).not.toContain(igState);
			const complete = (pasted: string) =>
				replay(
					`/api/publishing/connections/${ig.json.connection.id}/complete`,
					{
						pasted,
					},
				);
			const login = "https://www.facebook.com/connect/login_success.html";
			for (const pasted of [
				`${login}#access_token=${CANARY.igUser}&state=guessed`,
				`${login}#access_token=${CANARY.igUser}`,
				CANARY.igUser,
			]) {
				const refused = await complete(pasted);
				expect(refused.status, refused.text).toBe(400);
				expect(refused.json.error.code).toBe("not_this_sign_in");
				const still = await replay(
					`/api/publishing/connections/${ig.json.connection.id}`,
				);
				expect(still.json.connection.status).toBe("waiting");
			}
			// the person's paste (from the sign-in the daemon opened) connects
			const done = await complete(
				`${login}#access_token=${CANARY.igUser}&state=${igState}`,
			);
			expect(done.status, done.text).toBe(200);
			expect(done.json.connection.status).toBe("connected");
			expect(await names()).toEqual(channelsBefore);
		});

		test("nothing printed or written holds a token or a secret", () => {
			const secrets = [
				...Object.values(CANARY),
				YT_REFRESH,
				IG_PAGE,
				TT_REFRESH,
				APP_SECRET,
			];
			const files = [...textFiles(root)].map((p) => readFileSync(p, "utf8"));
			for (const text of [...printed, ...files, ...fake.log])
				for (const s of secrets) expect(text).not.toContain(s);
		});
	},
);

const BUILT_IN_SERVICE = `fishcut-test-publish-builtin-${process.pid}-${Date.now()}`;
const BUILT_IN_ID = "5678-builtin.apps.googleusercontent.com";

describe.skipIf(process.platform !== "darwin")(
	"the built-in app client (#1120)",
	() => {
		let home: string;
		let builtIn: RunningDaemon;
		let platforms: FakeServer;
		let relay: FakeRelay;
		beforeAll(async () => {
			home = tempDir("fc-publish-builtin.");
			platforms = startFakePlatforms();
			relay = startFakeRelay(platforms.url);
			const file = join(home, "built-in-apps.json");
			writeFileSync(
				file,
				JSON.stringify({
					youtube: {
						clientId: BUILT_IN_ID,
						clientSecret: CANARY.ytBuiltInSecret,
					},
				}),
			);
			// no FISHCUT_YOUTUBE_CLIENT_ID: the person set up no own app, as in fishcut.app
			builtIn = await startDaemon(home, {
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_API_BASE_YOUTUBE: platforms.url,
				FISHCUT_API_BASE_INSTAGRAM: platforms.url,
				FISHCUT_API_BASE_TIKTOK: platforms.url,
				FISHCUT_AUTH_RELAY_URL: relay.url,
				FISHCUT_KEYCHAIN_SERVICE: BUILT_IN_SERVICE,
				[BUILT_IN_APPS_FILE_ENV]: file,
			});
		});
		afterAll(async () => {
			await builtIn?.stop();
			relay?.stop();
			platforms?.stop();
			if (process.platform === "darwin")
				for (let i = 0; i < 20; i++)
					if (
						Bun.spawnSync(
							["security", "delete-generic-password", "-s", BUILT_IN_SERVICE],
							{ stdout: "ignore", stderr: "ignore" },
						).exitCode !== 0
					)
						break;
			cleanup(home);
		});
		const runHere = async (args: string[]) => {
			const r = await cli(builtIn.dataDir, [...args, "--json"]);
			printed.push(r.stdout, r.stderr);
			return r;
		};
		const youtube = async () =>
			(await runHere(["publish", "status"])).json.apps.find(
				(a: { platform: string }) => a.platform === "youtube",
			);

		// covers(command): publish-built-in-app
		test("connect with the built-in client, own app wins for new connections, clear goes back", async () => {
			expect(await youtube()).toMatchObject({
				configured: true,
				source: "built-in",
				builtIn: true,
				own: false,
			});
			const human = await cli(builtIn.dataDir, ["publish", "status"]);
			expect(human.stdout).toContain("Fishcut's built-in app client");

			const c = await runHere(["publish", "connect", "youtube"]);
			expect(c.code, c.stderr).toBe(0);
			const address = new URL(c.json.connection.authorizeUrl);
			expect(address.searchParams.get("client_id")).toBe(BUILT_IN_ID);
			expect(address.searchParams.get("code_challenge_method")).toBe("S256");
			const hop = await fetch(address, { redirect: "manual" });
			await fetch(hop.headers.get("location") ?? "");
			let channels: { platform: string; connected: boolean }[] = [];
			for (let i = 0; i < 100 && !channels.length; i++) {
				channels = (await runHere(["publish", "channels"])).json.channels;
				if (!channels.length) await Bun.sleep(50);
			}
			expect(channels).toMatchObject([
				{ platform: "youtube", connected: true },
			]);
			expect(platforms.state.ytTokenClients).toEqual([BUILT_IN_ID]);

			const set = await runHere([
				"publish",
				"app",
				"set",
				"youtube",
				"--params",
				'{"clientId":"1234-own.apps.googleusercontent.com"}',
			]);
			expect(set.code, set.stderr).toBe(0);
			expect(await youtube()).toMatchObject({ source: "own", builtIn: true });
			const own = await runHere(["publish", "connect", "youtube"]);
			expect(
				new URL(own.json.connection.authorizeUrl).searchParams.get("client_id"),
			).toBe("1234-own.apps.googleusercontent.com");

			const cleared = await runHere(["publish", "app", "clear", "youtube"]);
			expect(cleared.code, cleared.stderr).toBe(0);
			expect(await youtube()).toMatchObject({
				source: "built-in",
				own: false,
			});
			// the own app's settings route and clearing it are socket-only
			const port = await fetch(`${builtIn.url}/api/publishing/apps/youtube`, {
				method: "DELETE",
				headers: { Authorization: `Bearer ${builtIn.token}` },
			});
			expect(port.status).toBe(403);
			for (const text of printed)
				expect(text).not.toContain(CANARY.ytBuiltInSecret);
		});

		// covers(command): publish-auth-relay
		test("Instagram and TikTok connect through the auth relay with no app set up; the relay's secrets never reach the app", async () => {
			const status = (await runHere(["publish", "status"])).json.apps;
			for (const p of ["instagram", "tiktok"])
				expect(
					status.find((a: { platform: string }) => a.platform === p),
				).toMatchObject({ source: "built-in", relay: relay.url });
			const human = await cli(builtIn.dataDir, ["publish", "status"]);
			expect(human.stdout).toContain(`through the auth relay ${relay.url}`);
			for (const p of ["tiktok", "instagram"]) {
				const c = await runHere(["publish", "connect", p, "--name", `R-${p}`]);
				expect(c.code, c.stderr).toBe(0);
				expect(c.json.connection.paste).toBeUndefined();
				const address = new URL(c.json.connection.authorizeUrl);
				expect(address.origin + address.pathname).toBe(
					`${relay.url}/v1/${p}/authorize`,
				);
				// the person's browser: relay -> service consent -> relay callback -> the daemon's one-time server
				const answer = await fetch(address);
				expect(await answer.text()).toBe("Connected. Return to Fishcut.");
			}
			let channels: { name: string; platform: string; connected: boolean }[] =
				[];
			for (let i = 0; i < 100; i++) {
				channels = (await runHere(["publish", "channels"])).json.channels;
				if (channels.filter((c) => c.name.startsWith("R-")).length === 2) break;
				await Bun.sleep(50);
			}
			expect(
				channels
					.filter((c) => c.name.startsWith("R-"))
					.map((c) => `${c.name}:${c.connected}`)
					.sort(),
			).toEqual(["R-instagram:true", "R-tiktok:true"]);
			// the app secrets were sent by the relay, not by the daemon
			expect(platforms.state.ttTokenSecrets).toEqual([CANARY.relayTtSecret]);
			expect(platforms.state.igTokenSecrets).toEqual([CANARY.relayIgSecret]);
			const files = textFiles(home).map((p) => readFileSync(p, "utf8"));
			for (const text of [...printed, ...files])
				for (const s of [
					CANARY.relayTtSecret,
					CANARY.relayIgSecret,
					CANARY.relayStateKey,
					CANARY.ttAccess,
					CANARY.ttRefresh1,
					CANARY.igPage,
					CANARY.igUser,
				])
					expect(text).not.toContain(s);
		});
	},
);
