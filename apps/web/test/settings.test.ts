// The settings screen's own logic (#947, #1126, #2110): its address, the Cmd+, key, the shortcut table and the key badge.
// The screen in a real window is apikeys.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { KeyRow } from "@fishcut/core/providers";
import { parseRoute, routeHash } from "../src/app/router.ts";
import { badgeOf } from "../src/pages/settings/ui/ApiKeysSection.tsx";
import { tiktokProfileView } from "../src/pages/settings/ui/PublishingSection.tsx";
import {
	findSettings,
	isSettingsShortcut,
	pageHash,
	SETTINGS_GROUPS,
	SETTINGS_SECTIONS,
	settingsHash,
	settingsItem,
	settingsOf,
} from "../src/shared/lib/settings-nav.ts";
import { SHORTCUT_GROUPS, SHORTCUTS } from "../src/shared/lib/shortcuts.ts";

const row = (over: Partial<KeyRow>): KeyRow => ({
	name: "OPENROUTER_API_KEY",
	label: "OpenRouter",
	use: { ko: "", en: "" },
	url: "https://example.test",
	present: true,
	source: "keychain",
	removable: true,
	check: { kind: "http", note: "" },
	last: null,
	...over,
});

describe("settings address (#1126)", () => {
	test("skill links keep the working project and selecting another section clears the name", () => {
		const hash = `#/p/project-a?settings=skills&skill=${encodeURIComponent("한글-자막")}`;
		expect(settingsOf(hash)).toBe("skills");
		expect(settingsItem(hash, "skills")).toBe("한글-자막");
		expect(parseRoute(hash)).toEqual({
			page: "editor",
			projectId: "project-a",
		});
		expect(
			settingsItem(settingsHash(hash, "providers"), "skills"),
		).toBeUndefined();
		expect(
			settingsItem("#/?settings=keys&skill=ignored", "skills"),
		).toBeUndefined();
	});
	test("a 키 없음 줄 opens API 키 on its key; another section, or no key, opens on nothing (#2589)", () => {
		const hash = "#/p/project-a?settings=keys&key=PIXABAY_API_KEY";
		expect(settingsOf(hash)).toBe("keys");
		expect(settingsItem(hash, "keys")).toBe("PIXABAY_API_KEY");
		expect(settingsItem(hash, "skills")).toBeUndefined();
		expect(settingsItem("#/?settings=keys", "keys")).toBeUndefined();
		expect(
			settingsItem("#/?settings=sounds&key=PIXABAY_API_KEY", "keys"),
		).toBeUndefined();
	});
	test("?settings=<id> after a page's hash opens the settings screen over that page; an unknown id opens the first section", () => {
		expect(settingsOf("#/?settings=keys")).toBe("keys");
		for (const base of ["#/", "#/p/두번째"]) {
			const phoneSettings = settingsHash(base, "phone");
			expect(settingsOf(phoneSettings)).toBe("phone");
			expect(parseRoute(phoneSettings)).toEqual(parseRoute(base));
		}
		expect(settingsOf("#/p/abc?settings=shortcuts")).toBe("shortcuts");
		expect(settingsOf("#/videos?settings=nope")).toBe("appearance");
		expect(settingsOf("#/?settings")).toBe("appearance");
		expect(settingsOf("#/p/abc")).toBeNull();
		expect(settingsOf("#/")).toBeNull();
		expect(settingsOf("")).toBeNull();
	});

	test("reloading an open settings screen keeps its section and its page in the address", () => {
		const hash = "#/p/project-a?settings=phone";
		expect(settingsOf(hash)).toBe("phone");
		expect(parseRoute(hash)).toEqual({
			page: "editor",
			projectId: "project-a",
		});
	});

	test("the settings screen keeps the page's original route", () => {
		expect(parseRoute("#/p/abc?settings=keys")).toEqual({
			page: "editor",
			projectId: "abc",
		});
		expect(parseRoute("#/videos?settings=publishing")).toEqual({
			page: "videos",
		});
		expect(parseRoute("#/?settings=appearance")).toEqual({ page: "home" });
		expect(pageHash("#/p/a%2Fb?settings=keys")).toBe("#/p/a%2Fb");
		expect(settingsHash("#/p/abc", "keys")).toBe("#/p/abc?settings=keys");
		expect(settingsHash("#/p/abc?settings=keys", "publishing")).toBe(
			"#/p/abc?settings=publishing",
		);
		expect(settingsHash("", "keys")).toBe("#/?settings=keys");
		expect(routeHash({ page: "editor", projectId: "abc" })).toBe("#/p/abc");
	});

	// V1 #821, 4085867e8. A person can reach channel management without an open project and retains the originating page.
	test("publishing settings open from every start page and project, even after another settings section", () => {
		for (const base of [
			"#/",
			"#/videos",
			"#/metrics",
			"#/references",
			"#/p/project-a",
			"#/p/두번째",
		]) {
			for (const previous of [
				base,
				settingsHash(base, "appearance"),
				settingsHash(base, "keys"),
			]) {
				const channelSettings = settingsHash(previous, "publishing");
				expect(settingsOf(channelSettings)).toBe("publishing");
				expect(parseRoute(channelSettings)).toEqual(parseRoute(base));
				expect(pageHash(channelSettings)).toBe(base);
			}
		}
	});

	test("the old page address #/settings[/<id>] opens the settings screen from home", () => {
		expect(settingsOf("#/settings")).toBe("appearance");
		expect(settingsOf("#/settings/keys")).toBe("keys");
		expect(settingsOf("#/settings/nope")).toBe("appearance");
		expect(pageHash("#/settings/keys")).toBe("#/");
		expect(parseRoute("#/settings/keys")).toEqual({ page: "home" });
	});

	test("Cmd+, and Ctrl+, are the shortcut; Shift or Alt with it are not", () => {
		const key = (init: Partial<KeyboardEvent>) =>
			isSettingsShortcut({
				key: ",",
				metaKey: false,
				ctrlKey: false,
				altKey: false,
				shiftKey: false,
				...init,
			} as KeyboardEvent);
		expect(key({ metaKey: true })).toBe(true);
		expect(key({ ctrlKey: true })).toBe(true);
		expect(key({})).toBe(false);
		expect(key({ metaKey: true, shiftKey: true })).toBe(false);
	});
});

describe("설정 찾기 (#2589)", () => {
	const ids = (query: string) =>
		findSettings(SETTINGS_SECTIONS, query).map((s) => s.id);
	test("every section is in a group the sidebar shows, and nothing typed leaves them all in order", () => {
		const groups = SETTINGS_GROUPS.map((g) => g.id);
		for (const s of SETTINGS_SECTIONS) expect(groups).toContain(s.group);
		// the sidebar draws group by group: a section out of its group's run would move away from its place in the list
		expect(
			groups.flatMap((g) =>
				SETTINGS_SECTIONS.filter((s) => s.group === g).map((s) => s.id),
			),
		).toEqual(SETTINGS_SECTIONS.map((s) => s.id));
		expect(ids("")).toEqual(SETTINGS_SECTIONS.map((s) => s.id));
		expect(ids("  ")).toEqual(SETTINGS_SECTIONS.map((s) => s.id));
	});
	test("finds a section by its name, its group or a word of what is in it, whatever the case, spaces or jamo", () => {
		expect(ids("단축키")).toEqual(["shortcuts"]);
		expect(ids("유튜브")).toEqual(["publishing"]);
		expect(ids("chatgpt")).toEqual(["providers"]);
		// what answers in the 작업실 (#2826), and the agent that uses Fishcut from outside
		expect(ids("claude")).toEqual(["providers", "agents"]);
		expect(ids("claude code")).toEqual(["providers", "agents"]);
		expect(ids("codex")).toEqual(["providers", "agents"]);
		expect(ids("API키")).toEqual(["keys"]);
		expect(ids("실행취소")).toEqual(["shortcuts"]);
		expect(ids("스킬".normalize("NFD"))).toEqual(["skills"]);
		expect(ids("미디어와")).toEqual(["sounds", "pictures", "publishing"]);
		expect(ids("없는 말")).toEqual([]);
	});
});

describe("shortcut table", () => {
	test("lists the keys the editor handles that were missing: ⌘Y and Backspace", () => {
		const keys = SHORTCUTS.flatMap((s) => s.keys);
		expect(keys).toContain("⌘Y");
		expect(keys).toContain("Backspace");
	});

	test("또는 joins only synonyms: opposite directions are rows of their own (#1126)", () => {
		const does = (k: string) =>
			SHORTCUTS.filter((s) => s.keys.includes(k)).map((s) => s.does);
		expect(does("←")).toEqual(["한 프레임 뒤로"]);
		expect(does("→")).toEqual(["한 프레임 앞으로"]);
		expect(does("⇧←")).toEqual(["1초 뒤로"]);
		expect(does("⇧→")).toEqual(["1초 앞으로"]);
		for (const s of SHORTCUTS)
			if (s.keys.length > 1)
				expect(s.keys.some((k) => /[←→↑↓]/.test(k))).toBe(false);
	});

	test("one action per row, every row in a known group (#1126)", () => {
		for (const s of SHORTCUTS) {
			expect(SHORTCUT_GROUPS).toContain(s.group);
			expect(s.does).not.toMatch(/[,(]/);
			expect(s.keys.length).toBeGreaterThan(0);
		}
	});
});

describe("the API 키 list (#1126)", () => {
	test("the rows the settings list shows carry no key NAME, version word or command in their purpose; app secrets are not there", () => {
		const spec = JSON.parse(
			readFileSync(
				join(import.meta.dir, "../../../packages/core/providers/api-keys.json"),
				"utf8",
			),
		) as Record<
			string,
			{ label: string; use: { ko: string }; check: { kind: string } }
		>;
		const listed = Object.entries(spec).filter(
			([, k]) => k.check.kind !== "sign_in",
		);
		for (const [name, k] of listed) {
			expect(k.use.ko, name).not.toMatch(/[A-Z_]{8,}|\bv[12]\b|`/);
			expect(k.label, name).not.toMatch(/[A-Z_]{8,}|\bv[12]\b|`/);
		}
		const names = listed.map(([name]) => name);
		for (const secret of [
			"FISHCUT_YOUTUBE_CLIENT_SECRET",
			"FISHCUT_INSTAGRAM_APP_SECRET",
			"FISHCUT_TIKTOK_CLIENT_SECRET",
			"YOUTUBE_API_KEY",
		])
			expect(names).not.toContain(secret);
	});
});

describe("key badge", () => {
	const at = "2026-11-13T09:00:00.000Z";
	test("the four states of a key", () => {
		expect(badgeOf(row({ present: false, source: null }))).toEqual({
			state: "missing",
			text: "등록 안 됨",
		});
		expect(badgeOf(row({}))).toEqual({
			state: "registered",
			text: "등록됨(확인 안 함)",
		});
		expect(
			badgeOf(
				row({
					last: { state: "connected", message: "연결됨", checked_at: at },
				}),
			),
		).toEqual({ state: "connected", text: "연결됨" });
		expect(
			badgeOf(
				row({
					last: {
						state: "rejected",
						message: "키가 맞지 않음",
						checked_at: at,
					},
				}),
			),
		).toEqual({ state: "failed", text: "확인 실패" });
	});
});

describe("a TikTok channel's own words in the 게시 section (#1871)", () => {
	const AT = "2026-11-26T10:00:00.000Z";
	test("shows the bio, the verified mark and an https profile link", () => {
		expect(
			tiktokProfileView({
				description: "한국어 숏폼 채널",
				fetchedAt: AT,
				verified: true,
				link: "https://www.tiktok.com/@fake",
			}),
		).toEqual({
			bio: "한국어 숏폼 채널",
			note: null,
			verified: true,
			link: "https://www.tiktok.com/@fake",
		});
	});
	test("a link that is not https is never shown, and an unverified or unknown mark shows no badge", () => {
		for (const link of [
			"javascript:alert(1)",
			"snssdk1233://user/profile/1",
			"http://www.tiktok.com/@x",
			"not a url",
		])
			expect(
				tiktokProfileView({ description: "x", fetchedAt: AT, link }).link,
			).toBeNull();
		expect(
			tiktokProfileView({ description: "x", fetchedAt: AT, verified: false })
				.verified,
		).toBe(false);
		expect(
			tiktokProfileView({ description: "x", fetchedAt: AT }).verified,
		).toBe(false);
	});
	test("without a bio it says why: not read yet, none written, or the permission the connection lacks", () => {
		expect(tiktokProfileView(undefined).note).toContain("아직 읽지 않았습니다");
		expect(
			tiktokProfileView({ description: null, fetchedAt: AT }).note,
		).toContain("채널 설명이 없습니다");
		const old = tiktokProfileView({
			description: null,
			fetchedAt: AT,
			unavailable:
				"TikTok gives the bio ... Fishcut does not request that scope",
		});
		expect(old.bio).toBeNull();
		expect(old.note).toContain("user.info.profile");
		expect(old.note).toContain("다시 연결");
	});
});
