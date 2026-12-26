// proof: heavy browser
// Actual panel, window session, daemon & OAuth against loopback fakes. All
// credentials are synthetic and the test has its own temporary keychain service.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CANARY,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const videoId = "fakeVideo01";
const mediaId = "12345678";
const commentId = "98765432";

function platforms() {
	const fake = startFakePlatforms({
		ytScopes:
			"https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl",
	});
	const writes: string[] = [];
	const video = {
		id: videoId,
		snippet: {
			title: "Test title",
			channelId: "UCfakechannel0001",
			categoryId: "22",
			description: "Keep me",
			tags: ["ok"],
		},
		status: { privacyStatus: "private", publishAt: "2098-02-01T04:00:00Z" } as {
			privacyStatus: string;
			publishAt?: string;
		},
		processingDetails: { processingStatus: "succeeded" },
	};
	const comment = {
		id: commentId,
		media: { id: mediaId },
		hidden: false,
		text: "An example",
		timestamp: "2026-01-01T00:00:00Z",
		like_count: 1,
	};
	const provider = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const { pathname, search } = new URL(req.url);
			if (pathname === "/youtube/v3/videos") {
				if (req.method === "PUT") {
					const payload = (await req.json()) as Partial<typeof video>;
					if (payload.id !== videoId)
						return new Response(null, { status: 400 });
					if (payload.snippet) {
						writes.push("metadata_update");
						video.snippet = { ...video.snippet, ...payload.snippet };
					}
					if (payload.status) {
						writes.push(
							payload.status.publishAt ? "schedule_set" : "schedule_cancel",
						);
						video.status = payload.status;
					}
					return Response.json(video);
				}
				return Response.json({ items: [video] });
			}
			if (pathname === "/youtube/v3/commentThreads")
				return Response.json({ items: [] });
			if (pathname === `/graph/${mediaId}`)
				return Response.json({
					id: mediaId,
					owner: { id: "17841400000000001" },
				});
			if (pathname === `/graph/${mediaId}/comments`)
				return Response.json({ data: [comment] });
			if (pathname === `/graph/${commentId}`) {
				if (req.method === "POST") {
					writes.push("hide");
					// Simulate a lost confirmation by returning an unchanged comment on the next GET.
					return Response.json({ success: true });
				}
				return Response.json(comment);
			}
			return fetch(fake.url + pathname + search, {
				method: req.method,
				body: req.body,
				headers: req.headers,
				redirect: "manual",
			});
		},
	});
	return {
		url: `http://127.0.0.1:${provider.port}`,
		writes,
		video,
		stop() {
			provider.stop(true);
			fake.stop();
		},
	};
}

const post = (body: unknown) => ({
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});
async function connect(daemon: DaemonSession, origin: string) {
	const connectTo = async (platform: string) => {
		const result = (await daemon.socketJson(
			"/api/publishing/connect",
			post({ platform, manage: platform === "youtube" }),
		)) as { connection: { authorizeUrl: string; id: string } };
		return result.connection;
	};
	const yt = await connectTo("youtube");
	expect(new URL(yt.authorizeUrl).origin).toBe(origin);
	const redirect =
		(await fetch(yt.authorizeUrl, { redirect: "manual" })).headers.get(
			"location",
		) ?? "";
	expect(new URL(redirect).hostname).toBe("127.0.0.1");
	await fetch(redirect, { redirect: "manual" });
	const ig = await connectTo("instagram");
	const state = new URL(ig.authorizeUrl).searchParams.get("state");
	await daemon.socketJson(
		`/api/publishing/connections/${ig.id}/complete`,
		post({
			pasted: `https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
		}),
	);
	let channels: { connected: boolean; platform: string; id: string }[] = [];
	await until(async () => {
		channels = (
			(await daemon.json("/api/publishing")) as { channels: typeof channels }
		).channels;
		return channels.length === 2 && channels.every((c) => c.connected);
	}, "test provider sign-ins");
	return (platform: string) =>
		channels.find((c) => c.platform === platform)?.id ?? "";
}

const browserWithKeychain =
	process.platform === "darwin" ? browserTest : test.skip;
// covers(ui): publish-manage
describe("editing published video metadata and comments", () => {
	browserWithKeychain(
		"Manage existing posts in the editor, review, apply once and stop on lost confirmation",
		async () => {
			const root = mkdtempSync(join(tmpdir(), "fc-post-test."));
			const service = `fishcut-test-manage-${process.pid}-${Date.now()}`;
			const fake = platforms();
			let daemon: DaemonSession | undefined;
			let browser: BrowserSession | undefined;
			try {
				const web = await buildWeb(join(root, "web"));
				daemon = await startDaemon({
					attach: false,
					env: {
						FISHCUT_WEB_DIR: web,
						FISHCUT_PROJECTS_DIR: join(root, "projects"),
						FISHCUT_API_FAKE_ONLY: "1",
						FISHCUT_API_BASE_YOUTUBE: fake.url,
						FISHCUT_API_BASE_INSTAGRAM: fake.url,
						FISHCUT_KEYCHAIN_SERVICE: service,
						FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
						FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
						FISHCUT_INSTAGRAM_APP_ID: "123456789",
						FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
						FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
					},
				});
				const channel = await connect(daemon, fake.url);
				const made = (await daemon.json(
					"/api/projects/open",
					post({ create: true, name: "Post test" }),
				)) as { project: { id: string } };
				browser = await openBrowser({
					outDir: process.env.FISHCUT_E2E_OUT ?? root,
				});
				const { page } = browser;
				await page.goto(`${await daemon.launchUrl()}#/p/${made.project.id}`);
				await page.getByTestId("rail-publish").click();
				await page
					.getByTestId("publish-channel")
					.selectOption(channel("youtube"));
				await page.getByText("다른 게시물 관리", { exact: true }).click();
				await page.getByTestId("publish-video-id").fill(videoId);
				await page.getByTestId("manage-post").click();
				const dialog = page.getByTestId("manage-dialog");
				const button = (name: string) =>
					dialog.getByRole("button", { name, exact: true });
				const title = dialog.getByLabel("제목", { exact: true });
				await title.fill("New title");
				await button("게시 글 변경 검토").click();
				await dialog.getByTestId("manage-preview").waitFor();
				expect(await title.isDisabled()).toBe(true);
				expect(fake.writes).toEqual([]);
				await button("다시 편집").click();
				await title.fill("Only this one");
				await button("게시 글 변경 검토").click();
				const apply = dialog.getByTestId("manage-apply");
				await apply.waitFor();
				if (process.env.FISHCUT_E2E_OUT)
					await browser.shot("manage-post-review.png");
				await apply.click();
				await dialog.getByText("변경 사항을 적용했습니다.").waitFor();
				expect(fake.writes).toEqual(["metadata_update"]);
				expect(fake.video.snippet).toMatchObject({
					title: "Only this one",
					description: "Keep me",
					tags: ["ok"],
				});
				await dialog.getByTestId("manage-tab-schedule").click();
				const date = dialog.locator('input[type="datetime-local"]');
				await date.fill("2000-05-07T16:00");
				expect(await button("예약 공개 검토").isDisabled()).toBe(true);
				await date.fill("2099-06-07T16:00");
				await button("예약 공개 검토").click();
				await apply.click();
				await dialog.getByText("변경 사항을 적용했습니다.").waitFor();
				expect(fake.writes).toEqual(["metadata_update", "schedule_set"]);
				await button("예약 취소 검토").click();
				await apply.click();
				await dialog.getByText("변경 사항을 적용했습니다.").waitFor();
				expect(fake.video.status).toEqual({ privacyStatus: "private" });
				await dialog.getByTestId("manage-tab-caption").click();
				await dialog.getByLabel("자막 언어 코드").fill("ko");
				await dialog.getByLabel("자막 파일").setInputFiles({
					name: "example.vtt",
					mimeType: "text/vtt",
					buffer: Buffer.from(
						"WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nExample",
					),
				});
				await button("자막 추가 검토").click();
				await apply.waitFor();
				await button("다시 편집").click();
				await dialog.getByTestId("manage-tab-thumbnail").click();
				const png = await page.evaluate(
					() =>
						document
							.createElement("canvas")
							.toDataURL("image/png")
							.split(",")[1] ?? "",
				);
				await dialog.getByLabel("썸네일 이미지").setInputFiles({
					name: "example.png",
					mimeType: "image/png",
					buffer: Buffer.from(png, "base64"),
				});
				await button("썸네일 변경 검토").click();
				await apply.waitFor();
				expect(
					await dialog.getByTestId("manage-preview").textContent(),
				).toContain("sha256");
				await button("다시 편집").click();
				await dialog.getByTestId("manage-tab-comments").click();
				await dialog.getByLabel("댓글 내용").fill("Sample");
				await button("댓글 변경 검토").click();
				await apply.waitFor();
				await button("닫기").click();
				await page
					.getByTestId("publish-channel")
					.selectOption(channel("instagram"));
				await page.getByTestId("publish-video-id").fill(mediaId);
				await page.getByTestId("manage-post").click();
				await dialog.getByLabel("댓글 선택").selectOption(commentId);
				await dialog.getByLabel("할 일").selectOption("delete");
				await button("댓글 변경 검토").click();
				await apply.waitFor();
				if (process.env.FISHCUT_E2E_OUT)
					await browser.shot("manage-comment-review.png");
				expect(await apply.isDisabled()).toBe(true);
				await dialog.getByRole("checkbox").check();
				expect(await apply.isEnabled()).toBe(true);
				await button("다시 편집").click();
				await dialog.getByLabel("할 일").selectOption("hide");
				await button("댓글 변경 검토").click();
				await apply.click();
				await dialog.getByText(/처리 결과를 확인할 수 없습니다/).waitFor();
				expect(await apply.count()).toBe(0);
				expect(await button("댓글 변경 검토").isDisabled()).toBe(true);
				expect(fake.writes).toEqual([
					"metadata_update",
					"schedule_set",
					"schedule_cancel",
					"hide",
				]);
				expect(
					browser.errors.filter((e) => e.startsWith("pageerror:")),
				).toEqual([]);
			} finally {
				await browser?.close();
				await daemon?.stop();
				fake.stop();
				for (let n = 0; n < 6; n++)
					if (
						Bun.spawnSync(
							["security", "delete-generic-password", "-s", service],
							{ stdout: "ignore", stderr: "ignore" },
						).exitCode !== 0
					)
						break;
				rmSync(root, { recursive: true, force: true });
			}
		},
		120_000,
	);
});
