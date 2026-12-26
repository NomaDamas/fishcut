// proof: heavy browser
import { expect } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { publishingDir } from "@fishcut/core/data-folder";
import { PublishingStore } from "@fishcut/core/publishing";
import {
	CANARY,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { cleanup, cli, startDaemon, tempDir } from "../../cli/test/helpers.ts";
import { buildWeb } from "../build.ts";
import { CLIP_SOURCE, writeFixtureProject } from "./fixture-project.ts";

// fca56deaf: CLI and panel present the same review rows; the panel omits the CLI's approval hash and next command.
browserTest(
	"the publish panel displays the terminal review rows for the same project and channel",
	async () => {
		const root = tempDir("fc-review-parity.");
		const fake = startFakePlatforms({
			ttScopes: "user.info.basic,video.upload,video.publish",
			ttCreator: { duet_disabled: true },
		});
		const service = `fishcut-test-review-${crypto.randomUUID()}`;
		const project = join(root, "projects", "editor");
		const data = join(root, "data");
		const platforms = ["youtube", "instagram", "tiktok"] as const;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		let browser: BrowserSession | undefined;
		try {
			writeFixtureProject(project);
			const store = new PublishingStore(publishingDir(data));
			for (const platform of platforms) {
				store.saveChannel({
					id: platform,
					platform,
					name: `Fixture ${platform}`,
					...(platform === "youtube"
						? { defaults: { privacyStatus: "unlisted" as const } }
						: {}),
					createdAt: "2026-01-02T00:00:00Z",
				});
			}
			store.saveChannel({
				id: "youtube-public",
				platform: "youtube",
				name: "Second YouTube channel",
				createdAt: "2026-01-02T00:00:00Z",
				defaults: { privacyStatus: "public" },
			});
			daemon = await startDaemon(
				root,
				{
					FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
					FISHCUT_OUTPUT_DIR: join(root, "output"),
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_KEYCHAIN_SERVICE: service,
					FISHCUT_API_BASE_TIKTOK: fake.url,
					FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
					FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
					FISHCUT_CHANNEL_SYNC: "off",
					FISHCUT_PUBLISH_POLL_MS: "0",
					FISHCUT_SLEEP_HOLD: "off",
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
				data,
			);
			const opened = await cli(data, ["--project", project, "show", "--json"]);
			expect(opened.code, opened.stdout + opened.stderr).toBe(0);
			const { id, output_path, path } = opened.json.project;
			const initialTags = ["RAG, 검색", "AI"] as const;
			store.saveCopy(
				path,
				{
					title: "Saved copy",
					description: "Stored through the API",
					pinnedComment: "",
					tags: initialTags,
				},
				"seed",
			);
			mkdirSync(output_path, { recursive: true });
			copyFileSync(CLIP_SOURCE, join(output_path, "fixture.mp4"));

			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1440, height: 900 },
			});
			const { page } = browser;
			const launch = (await fetch("http://localhost/api/launch-url", {
				unix: daemon.socket,
			}).then((r) => r.json())) as { url: string };
			await page.goto(`${launch.url}#/p/${encodeURIComponent(id)}`);
			await page.getByTestId("rail-publish").click();
			const rows = page
				.getByTestId("publish-review-lines")
				.getByRole("listitem");
			const checkPresentation = async (stdout: string) => {
				const lines = stdout.split("\n");
				const end = lines.findIndex((line) => line.startsWith("approval:"));
				expect(end).toBeGreaterThan(0);
				expect(lines[end + 1]).toBe("no problems found");
				expect(await rows.allTextContents()).toEqual(lines.slice(0, end));
				const wraps = await rows.evaluateAll((items) =>
					items
						.filter((item) => item.textContent?.startsWith(" "))
						.map((item) => getComputedStyle(item).whiteSpace),
				);
				expect(wraps.every((style) => style === "pre-wrap")).toBe(true);
				return lines.slice(0, end);
			};
			const select = page.getByTestId("publish-channel");
			const privacySelect = page.getByTestId("publish-privacy");
			const review = page.getByTestId("publish-review");
			const tag1 = page.getByRole("textbox", { name: "태그 1", exact: true });
			const config = { channel: "youtube" };
			const nextJob = () =>
				page.waitForRequest(
					(request) =>
						request.method() === "POST" &&
						new URL(request.url()).pathname.endsWith("/jobs"),
				);
			await select.selectOption(config.channel);
			expect(
				await privacySelect.locator("option:checked").innerText(),
			).toContain("일부 공개");
			expect(await tag1.inputValue()).toBe(initialTags[0]);
			const [first] = await Promise.all([nextJob(), review.click()]);
			expect(first.postDataJSON()).toEqual({
				type: "publish.review",
				params: config,
			});
			await rows.filter({ hasText: "privacy: unlisted" }).waitFor();
			expect(store.copyHistory(path).map((entry) => entry.label)).toEqual([
				"seed",
			]);
			expect(store.copyHistory(path)[0]?.copy.tags).toEqual(initialTags);

			// Capture exactly what would be sent, after reading the approval from the real CLI review.
			const checkUpload = async (
				params: Record<string, string | boolean>,
				approval: string,
				afterUpload?: () => void,
			) => {
				expect(approval).toMatch(/^[a-f0-9]{64}$/);
				await page.route(
					`**/api/projects/${id}/jobs`,
					async (route) => {
						afterUpload?.();
						await route.fulfill({
							json: {
								ok: true,
								job: {
									type: "publish.upload",
									status: "done",
									result: { record: { status: "complete" } },
								},
							},
						});
					},
					{ times: 1 },
				);
				const [upload] = await Promise.all([
					nextJob(),
					page.getByTestId("publish-upload").click(),
				]);
				expect(upload.postDataJSON()).toEqual({
					type: "publish.upload",
					params: {
						...params,
						approval,
					},
				});
				await page
					.getByTestId("publish-status")
					.getByText("올렸습니다", { exact: true })
					.waitFor();
			};
			const defaultReview = await cli(data, [
				"--project",
				project,
				"publish",
				"review",
				config.channel,
				"--json",
			]);
			const externalTags = [" CLI, tag ", "", "줄\n바꿈"];
			await checkUpload(config, defaultReview.json.job.result.approval, () => {
				const current = store.state().copies[path];
				if (!current) throw new Error("missing fixture copy");
				store.saveCopy(
					path,
					{ ...current, tags: externalTags },
					"external edit",
				);
			});
			const saved = () =>
				page.waitForResponse(
					(response) =>
						response.request().method() === "POST" &&
						new URL(response.url()).pathname.endsWith("/publishing/copy"),
				);
			const waitForFirstTag = (value: string) =>
				page.waitForFunction(
					(expected) =>
						document.querySelector<HTMLInputElement>(
							'input[aria-label="태그 1"]',
						)?.value === expected,
					value,
				);
			await waitForFirstTag(externalTags[0] ?? "");
			const titleField = page.getByTestId("publish-title");
			await titleField.fill("Only the title changed");
			const [changedTitle] = await Promise.all([saved(), titleField.blur()]);
			expect(changedTitle.request().postDataJSON()).toEqual({
				title: "Only the title changed",
			});
			expect(store.copyHistory(path).at(-1)?.copy.tags).toEqual(externalTags);
			// Even an empty legacy tag is kept until its own delete button is pressed.
			await Promise.all([
				saved(),
				page.getByRole("button", { name: "태그 2 삭제" }).click(),
			]);
			expect(store.copyHistory(path).at(-1)?.copy.tags).toEqual([
				" CLI, tag ",
				"줄\n바꿈",
			]);
			await page.getByTestId("publish-restore-0").click();
			await waitForFirstTag("RAG, 검색");

			await tag1.fill("RAG, retrieval");
			await Promise.all([saved(), tag1.blur()]);
			const added = page.getByRole("textbox", { name: "새 태그" });
			await added.fill("AI, 검색");
			await Promise.all([
				saved(),
				page.getByRole("textbox", { name: "태그 3", exact: true }).blur(),
			]);
			expect(store.copyHistory(path).at(-1)?.copy.tags).toEqual([
				"RAG, retrieval",
				"AI",
				"AI, 검색",
			]);
			await Promise.all([
				saved(),
				page.getByRole("button", { name: "태그 2 삭제" }).click(),
			]);
			expect(store.copyHistory(path).at(-1)?.copy.tags).toEqual([
				"RAG, retrieval",
				"AI, 검색",
			]);
			await page.getByTestId("publish-restore-0").click();
			await waitForFirstTag("RAG, 검색");

			// Hold the first write before it reaches the real store. Deleting and restoring stay in click order.
			const hold = Promise.withResolvers<void>();
			const started = Promise.withResolvers<void>();
			const before = store.copyHistory(path).length;
			await page.route(
				`**/api/projects/${id}/publishing/copy`,
				async (route) => {
					started.resolve();
					await hold.promise;
					await route.continue();
				},
				{ times: 1 },
			);
			await tag1.fill("Waiting for save");
			await tag1.blur();
			await started.promise;
			try {
				await page.getByRole("button", { name: "태그 1 삭제" }).click();
				await page.getByTestId("publish-restore-0").click();
			} finally {
				hold.resolve();
			}
			await waitForFirstTag("RAG, 검색");
			expect(
				store
					.copyHistory(path)
					.slice(before)
					.map((entry) => entry.copy.tags),
			).toEqual([["Waiting for save", "AI"], ["AI"], initialTags]);

			await privacySelect.selectOption("private");
			await select.selectOption("youtube-public");
			expect(
				await privacySelect.locator("option:checked").innerText(),
			).toContain("기본값 (공개)");
			await review.click();
			await rows.filter({ hasText: "privacy: public" }).waitFor();
			const notice = page
				.getByTestId("publish-actions")
				.getByTestId("publish-youtube-notice");
			const uploadButton = page.getByTestId("publish-upload");
			expect(await notice.innerText()).toContain("커뮤니티 가이드");
			expect(await notice.innerText()).toContain(
				await uploadButton.innerText(),
			);
			expect(await notice.getByRole("link").getAttribute("href")).toBe(
				"https://www.youtube.com/t/terms",
			);
			const kids = page.getByTestId("publish-made-for-kids");
			const synthetic = page.getByTestId("publish-contains-synthetic-media");
			await kids.selectOption("true");
			expect(await uploadButton.isDisabled()).toBe(true);
			await review.click();
			await rows.filter({ hasText: "made for kids: yes" }).waitFor();
			const previousLanguage = await page.evaluate(() => {
				const original = document.documentElement.lang;
				document.documentElement.lang = "en";
				return original;
			});
			await synthetic.selectOption("true");
			expect(await uploadButton.isDisabled()).toBe(true);
			await review.click();
			await rows.filter({ hasText: "contains synthetic media: yes" }).waitFor();
			expect(await notice.innerText()).toContain(
				"YouTube Community Guidelines",
			);
			expect(await notice.innerText()).toContain(
				await uploadButton.innerText(),
			);
			expect(await uploadButton.getAttribute("aria-describedby")).toBe(
				await notice.getAttribute("id"),
			);
			await page.evaluate((lang) => {
				document.documentElement.lang = lang;
			}, previousLanguage);
			const declarations = {
				made_for_kids: true,
				contains_synthetic_media: true,
			};
			const flagged = await cli(data, [
				"--project",
				project,
				"publish",
				"review",
				"youtube-public",
				"--params",
				JSON.stringify(declarations),
				"--json",
			]);
			expect(flagged.json.job.result.upload_notice).toContain(
				"YouTube Community Guidelines",
			);
			await checkUpload(
				{ channel: "youtube-public", ...declarations },
				flagged.json.job.result.approval,
			);
			await select.selectOption("youtube");
			expect(await kids.inputValue()).toBe("false");
			expect(await synthetic.inputValue()).toBe("false");
			const cases = [
				{ privacy: "private", description: "한 줄" },
				{ privacy: "unlisted", description: "First line\n둘째 줄" },
				{ privacy: "public", description: "Line one\n\n마지막 줄" },
			] as const;
			for (const platform of platforms) {
				for (const { privacy, description } of cases) {
					const title = `${platform} ${privacy}`;
					await page.getByTestId("publish-channel").selectOption(platform);
					if (platform === "youtube") await privacySelect.selectOption(privacy);
					else expect(await privacySelect.count()).toBe(0);
					await page.getByTestId("publish-title").fill(title);
					await page.getByTestId("publish-description").fill(description);
					await page.getByTestId("publish-review").click();
					await rows.filter({ hasText: `title: ${title}` }).waitFor();
					const terminal = await cli(data, [
						"--project",
						project,
						"publish",
						"review",
						platform,
						"--params",
						JSON.stringify(platform === "youtube" ? { privacy } : {}),
					]);
					expect(terminal.code, terminal.stdout + terminal.stderr).toBe(0);
					const shown = await checkPresentation(terminal.stdout);
					const isYouTube = platform === "youtube";
					expect(await notice.count()).toBe(isYouTube ? 1 : 0);
					expect(await kids.count()).toBe(isYouTube ? 1 : 0);
					expect(await synthetic.count()).toBe(isYouTube ? 1 : 0);
					expect(
						terminal.stdout.includes("https://www.youtube.com/t/terms"),
					).toBe(isYouTube);
					const words =
						platform === "youtube" ? description : `${title}\n\n${description}`;
					const field = platform === "youtube" ? "description" : "caption";
					const expected = words.includes("\n")
						? [`${field}:`, ...words.split("\n").map((line) => `  ${line}`)]
						: [`${field}: ${words}`];
					const at = shown.indexOf(expected[0] ?? "");
					expect(shown.slice(at, at + expected.length)).toEqual(expected);
					if (privacy === "public") {
						const approved = terminal.stdout
							.split("\n")
							.find((line) => line.startsWith("approval: "));
						expect(approved).toBeDefined();
						await checkUpload(
							platform === "youtube"
								? { channel: platform, privacy }
								: { channel: platform },
							approved?.slice("approval: ".length) ?? "",
						);
					}
					if (platform === "youtube") {
						expect(shown).toContain(`privacy: ${privacy}`);
						expect(shown).toContain("contains synthetic media: no");
					} else if (platform === "instagram") {
						expect(shown).toContain(
							"privacy: public (Instagram has no private or scheduled reels)",
						);
						expect(shown).toContain(
							"upload: direct to Instagram (Google Drive is not connected)",
						);
						expect(shown).toContain("ai generated: no");
					} else {
						expect(shown).toContain(
							"privacy: not set here (an inbox draft is posted from the TikTok app, where the person picks it)",
						);
						expect(shown).toContain("TikTok: draft in the account's inbox");
					}
				}
			}
			// Direct Post now requires a live (here, fake) connection during review. Use a dedicated keychain service.
			if (process.platform !== "darwin") return;
			const connected = await cli(data, [
				"publish",
				"connect",
				"tiktok",
				"--name",
				"Direct test",
				"--params",
				JSON.stringify({ direct_post: true }),
				"--json",
			]);
			expect(connected.code, connected.stderr).toBe(0);
			const auth = connected.json.connection.authorizeUrl;
			expect(new URL(auth).origin).toBe(fake.url);
			const hop = await fetch(auth, { redirect: "manual" });
			await fetch(hop.headers.get("location") ?? "");
			const directId = store
				.state()
				.channels.find((c) => c.name === "Direct test")?.id;
			expect(directId).toBeDefined();
			if (!directId) throw new Error("The fake TikTok connection failed");
			await page.reload();
			await page.getByTestId("rail-publish").click();
			await select.selectOption(directId);
			await page.getByTestId("publish-tt-mode").selectOption("direct");
			await page.getByTestId("publish-tt-creator").waitFor();
			expect(await page.getByTestId("publish-tt-privacy").inputValue()).toBe(
				"",
			);
			expect(await page.getByTestId("publish-tt-duet").isDisabled()).toBe(true);
			expect(await review.isDisabled()).toBe(true);
			await page.getByTestId("publish-tt-comment").check();
			for (const [level, ai] of [
				["SELF_ONLY", false],
				["PUBLIC_TO_EVERYONE", true],
			] as const) {
				const args = [
					"--project",
					project,
					"publish",
					"review",
					directId,
					"--params",
					JSON.stringify({
						tiktok_mode: "direct",
						tiktok_consent: true,
						tiktok_privacy: level,
						ai_generated: ai,
						allow_comment: true,
					}),
				];
				await page.getByTestId("publish-tt-privacy").selectOption(level);
				await page.getByTestId("publish-tt-ai").setChecked(ai);
				await page.getByTestId("publish-tt-consent").check();
				const terminal = await cli(data, args);
				expect(terminal.code, terminal.stderr).toBe(0);
				await page.getByTestId("publish-review").click();
				await page
					.getByTestId("publish-review-lines")
					.getByText(`privacy: ${level}`, { exact: true })
					.waitFor();
				const shown = await checkPresentation(terminal.stdout);
				const video = page.getByTestId("publish-preview");
				await video.waitFor();
				await page
					.locator('[data-testid="publish-upload"]:enabled')
					.waitFor({ timeout: 5000 });
				expect(
					await video.evaluate((v) => (v as HTMLVideoElement).videoWidth),
				).toBe(540);
				expect(shown).toContain(`ai generated: ${ai ? "yes" : "no"}`);
				expect(shown).toContain(
					"TikTok: Direct Post, allow comment yes, allow duet no, allow stitch no",
				);
			}
			await page.getByTestId("publish-tt-disclose").check();
			expect(await review.isDisabled()).toBe(true);
			await page.getByTestId("publish-tt-paid").check();
			expect(
				await page
					.getByTestId("publish-tt-privacy")
					.locator('[value="SELF_ONLY"]')
					.evaluate((e) => (e as HTMLOptionElement).disabled),
			).toBe(true);
			const consent = page.getByTestId("publish-tt-consent");
			const upload = page.getByTestId("publish-upload");
			expect(await consent.isChecked()).toBe(false);
			await consent.check();
			await titleField.fill("A different copy");
			expect(await consent.isChecked()).toBe(false);
			expect(await review.isDisabled()).toBe(true);
			const reviewDirect = async () => {
				await consent.check();
				await review.click();
				await page
					.locator('[data-testid="publish-upload"]:enabled')
					.waitFor({ timeout: 5000 });
			};
			await reviewDirect();
			// A fresh render from outside this tab invalidates the approval even when the filename did not change.
			const clip = join(output_path, "fixture.mp4");
			appendFileSync(clip, "new render");
			await review.click();
			await page
				.getByTestId("publish-status")
				.getByText(/영상이 바뀌었습니다/)
				.waitFor();
			expect(await consent.isChecked()).toBe(false);
			expect(await upload.isDisabled()).toBe(true);
			copyFileSync(CLIP_SOURCE, clip);
			await page.getByTestId("publish-timing").selectOption("later");
			await page.getByTestId("publish-at").fill("2098-01-02T12:00");
			await reviewDirect();
			await upload.click();
			const scheduled = page.locator(
				'[data-testid^=publish-schedule-][data-status="scheduled"]',
			);
			await scheduled.waitFor({ timeout: 5000 });
			expect(await page.getByTestId("publish-tt-mode").inputValue()).toBe(
				"inbox",
			);
			await scheduled.getByRole("button", { name: "예약 취소" }).click();
			await page.getByTestId("publish-tt-mode").selectOption("direct");
			await page.getByTestId("publish-tt-creator").waitFor();
			expect(await page.getByTestId("publish-tt-privacy").inputValue()).toBe(
				"",
			);
			expect(await page.getByTestId("publish-tt-disclose").isChecked()).toBe(
				false,
			);
			expect(await consent.isChecked()).toBe(false);
			expect(await upload.isDisabled()).toBe(true);
			await page.getByTestId("publish-timing").selectOption("now");
			await page.getByTestId("publish-tt-privacy").selectOption("SELF_ONLY");
			await reviewDirect();
			await upload.click();
			await page
				.locator('[data-testid^=publish-record-][data-status="complete"]')
				.waitFor({ timeout: 5000 });
			expect(fake.state.ttInits.length).toBe(1);
			expect(await page.getByTestId("publish-tt-mode").inputValue()).toBe(
				"inbox",
			);
			expect(await consent.count()).toBe(0);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			fake.stop();
			if (process.platform === "darwin")
				Bun.spawnSync(["security", "delete-generic-password", "-s", service], {
					stdout: "ignore",
					stderr: "ignore",
				});
			cleanup(root);
		}
	},
	60_000,
);
