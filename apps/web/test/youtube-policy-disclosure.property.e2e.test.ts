// proof: heavy browser
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator } from "playwright";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import type { daemon as webApi } from "../src/shared/api/daemon.ts";
import { PRIVACY_CONTACT } from "../src/shared/lib/legal.ts";

/**
 * What the policy has to say in each language (#1283): without one of these, something Fishcut does with the person's
 * data goes unsaid. The web policy (the fishcut-site repository) says the same in its sections 4 to 9.
 */
const DISCLOSURES = {
	ko: [
		"프로젝트 정보, 연결한 채널의 지표, 저장한 레퍼런스와 메모, 받아 둔 공개 게시물, 적어 둔 말, 에이전트가 읽은 파일과 명령 결과",
		"직접 등록한 모델 서버",
		"AI 에이전트에게 지표가 필요한 질문이나 일을 맡기면 그 내용은 고른 모델의 서비스로 전송됩니다",
		"유입 경로와 시청자 분포(국가, 연령대와 성별, 구독 여부)",
		"읽을 문장, 프롬프트, 검색어, 영상 주소",
		"권한 모드를 YOLO로 바꾸거나",
		"사용 통계나 오류 보고서를 운영자에게 보내지 않습니다",
		"암호화되지 않은 연결(HTTP)",
		"로그인이 달라도 이 주소에 접속할 수 있는 기기는 모두 프로젝트를 보고 편집하고",
		"AI 작업실과 지표는 이 Mac과 같은 Tailscale 로그인의 기기에만 열립니다",
		"검색 기록과 저장하지 않은 후보는 7일이 지나면 지우고",
		"적어 둔 말은 지울 때까지 남습니다",
		"pi-sessions",
		"~/.local/share/tts/voices",
		"처리위탁과 국외 이전",
		PRIVACY_CONTACT,
	],
	en: [
		"youtube.force-ssl",
		"per-video revenue",
		"anyone who has the link",
		"Limited Use",
		"separate Business access",
		"your connected channels’ metrics, saved references and your notes on them, public posts already on this device, your saved words, files and command results",
		"they are sent to the service of the model you choose",
		"audience breakdowns by country, age, gender and subscription",
		"set the permission mode to YOLO",
		"no usage statistics or error reports",
		"unencrypted connection (HTTP)",
		"even with a different login, can view and edit projects",
		"open only for devices with the same Tailscale login",
		"after 7 days",
		"Saved words stay until you remove them",
		"pi-sessions",
		"~/.local/share/tts/voices",
		PRIVACY_CONTACT,
	],
} as const;

async function checkTermsLinks(section: Locator) {
	for (const [name, href] of [
		["YouTube 서비스 약관", "https://www.youtube.com/t/terms"],
		["Google 개인정보처리방침", "https://policies.google.com/privacy"],
	] as const) {
		const link = section.getByRole("link", { name, exact: true });
		await link.waitFor();
		expect(await link.getAttribute("href")).toBe(href);
	}
}

// 2468bbeac: people can read the YouTube terms and find Google's permissions page from the connection settings.
browserTest(
	"YouTube terms and the privacy notice stay accessible across client and channel states",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fishcut-youtube-notice."));
		const service = `fishcut-test-youtube-notice-${crypto.randomUUID()}`;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		let browser: BrowserSession | undefined;
		try {
			const web = await buildWeb(join(root, "web"));
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					PI_CODING_AGENT_DIR: join(root, "pi"),
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_KEYCHAIN_SERVICE: service,
				},
			});
			browser = await openBrowser({ outDir: join(root, "screens") });
			const { page } = browser;
			const state: Awaited<ReturnType<typeof webApi.publishing>> = {
				channels: [],
				apps: [],
				drive: { connected: false, configured: false, folder: "" },
				records: [],
				metrics: {},
				keychain_service: service,
			};
			await page.route("**/api/publishing", (r) =>
				r.fulfill({ json: { ok: true, ...state } }),
			);
			await page.route("**/api/keys", (r) =>
				r.fulfill({ json: { ok: true, keys: [] } }),
			);
			await page.goto(`${await daemon.launchUrl()}#/?settings=appearance`);
			const settings = page.getByTestId("settings-view");
			const youtube = settings.getByTestId("publishing-platform-youtube");
			const notice = youtube.getByTestId("publishing-youtube-terms");
			const policy = settings.getByTestId("privacy-policy");
			for (const source of [null, "built-in", "own"] as const) {
				state.apps = [
					{
						platform: "youtube",
						configured: source !== null,
						source,
						builtIn: source === "built-in",
						own: source === "own",
						relay: null,
						settings: [],
						secret: { name: "", present: source === "own", source: null },
					},
				];
				for (const connection of [
					"no channel",
					"reconnect",
					"connected",
				] as const) {
					state.channels =
						connection === "no channel"
							? []
							: [
									{
										id: "ch_studio",
										platform: "youtube",
										name: "Studio",
										account: { id: "UCfixture", title: "Studio" },
										connected: connection === "connected",
									},
								];
					await settings.getByTestId("settings-section-publishing").click();
					await notice.waitFor();
					expect(
						await settings
							.getByTestId("publishing-app-youtube")
							.getAttribute("data-source"),
					).toBe(source ?? "none");
					expect(
						await youtube.getByTestId("publish-connect-youtube").isEnabled(),
					).toBe(source !== null);
					const row = youtube.getByTestId("publishing-channel-ch_studio");
					if (connection === "no channel") expect(await row.count()).toBe(0);
					else
						expect(await row.getAttribute("data-connected")).toBe(
							String(connection === "connected"),
						);
					expect(await notice.innerText()).toContain(
						"YouTube를 연결하면 YouTube API Services를 쓰게 되며 YouTube 서비스 약관과 Fishcut 개인정보 처리방침에 동의하는 것입니다.",
					);
					await checkTermsLinks(notice);
					await notice
						.getByRole("button", {
							name: "Fishcut 개인정보 처리방침",
							exact: true,
						})
						.click();
					await policy.waitFor();
					const permissions = policy.getByRole("link", {
						name: "Google 계정의 앱 권한 페이지",
						exact: true,
					});
					expect(await permissions.getAttribute("href")).toBe(
						"https://security.google.com/settings/security/permissions",
					);
					await checkTermsLinks(policy);
				}
			}
			const korean = await policy.innerText();
			for (const text of DISCLOSURES.ko) expect(korean).toContain(text);
			// The editor reads the document language when the settings section mounts.
			await settings.getByTestId("settings-section-appearance").click();
			await page.evaluate(() => {
				document.documentElement.lang = "en";
			});
			await settings.getByTestId("settings-section-about").click();
			await policy.waitFor();
			expect(await policy.getAttribute("lang")).toBe("en");
			const words = await policy.innerText();
			for (const text of DISCLOSURES.en) expect(words).toContain(text);
			for (const [name, url] of [
				["YouTube Terms of Service", "https://www.youtube.com/t/terms"],
				["Google Privacy Policy", "https://policies.google.com/privacy"],
				[
					"Google Account permissions",
					"https://security.google.com/settings/security/permissions",
				],
				[
					"Google API Services User Data Policy",
					"https://developers.google.com/terms/api-services-user-data-policy",
				],
				["Online privacy policy", "https://fishcut.nomadamas.org/en/privacy/"],
				["Fishcut terms of use", "https://fishcut.nomadamas.org/en/terms/"],
			] as const)
				expect(
					await policy
						.getByRole("link", { name, exact: true })
						.getAttribute("href"),
				).toBe(url);
			await settings.getByTestId("settings-section-publishing").click();
			await notice.waitFor();
			expect(await notice.innerText()).toContain(
				"Connecting YouTube uses YouTube API Services and means you agree to the YouTube Terms of Service and the Fishcut privacy policy.",
			);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000,
);
