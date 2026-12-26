// The 동기화 rows of the 지표 page (glossary 동기화, #1674): what each line and button says, and what it never says. The
// page in a real window, with a daemon that reads a fake service, is metrics.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	INSTAGRAM_INSIGHT_SCOPES,
	YOUTUBE_INSIGHT_SCOPES,
} from "@fishcut/core/publishing";
import {
	CHANNEL_SYNC_INTERVAL_HOURS,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
} from "@fishcut/core/publishing/metrics-read";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	SYNC_ALL,
	SYNC_VIEW,
	type SyncEvent,
	type SyncView,
	saidAfter,
	syncErrorAbove,
	syncNeedsAttention,
	syncNotice,
	syncRowSays,
	syncStep,
} from "../src/pages/metrics/lib/sync.ts";
import {
	type ChannelSyncControl,
	ChannelSyncPanel,
	channelsLeft,
	lastSyncLine,
	phoneSyncLine,
	pressArrived,
	syncAllHint,
	syncButton,
	syncNextLine,
	syncStateLine,
} from "../src/pages/metrics/ui/ChannelSync.tsx";
import type {
	ChannelMetricsRead,
	ChannelSyncAnswer,
	ChannelSyncResult,
	ChannelSyncState,
	ChannelSyncStatus,
} from "../src/shared/api/index.ts";
import {
	isSyncWarning,
	SYNC_SCOPE_LABEL,
	syncErrorText,
} from "../src/shared/lib/index.ts";

const status = (patch: Partial<ChannelSyncStatus> = {}): ChannelSyncStatus => ({
	channelId: "yt-main",
	platform: "youtube",
	name: "Main",
	attemptedAt: null,
	syncedAt: null,
	listed: null,
	added: null,
	errors: [],
	counts: null,
	nextAutoAt: null,
	...patch,
});

const result = (patch: Partial<ChannelSyncResult>): ChannelSyncResult => ({
	channelId: "yt-main",
	platform: "youtube",
	name: "Main",
	status: "synced",
	attemptedAt: "2026-11-24T09:00:00.000Z",
	listed: 3,
	added: 1,
	observed: 3,
	errors: [],
	...patch,
});

describe("the line of a channel's last sync", () => {
	test("never synced, read, failed before the first read, and failed after a read each say so", () => {
		expect(syncStateLine(status(), false)).toBe("아직 동기화하지 않음");
		expect(
			syncStateLine(
				status({
					attemptedAt: "2026-11-24T09:00:00.000Z",
					syncedAt: "2026-11-24T09:00:00.000Z",
					listed: 12,
					added: 2,
				}),
				false,
			),
		).toContain("영상 12개, 새 영상 2개");
		expect(
			syncStateLine(status({ attemptedAt: "2026-11-24T09:00:00.000Z" }), false),
		).toContain("영상 목록을 읽지 못함");
		const failedLater = syncStateLine(
			status({
				attemptedAt: "2026-11-24T12:00:00.000Z",
				syncedAt: "2026-11-24T09:00:00.000Z",
				listed: 12,
				added: 0,
				errors: [{ scope: "sync", reason: "network" }],
			}),
			false,
		);
		expect(failedLater).toContain("영상 12개");
		expect(failedLater).toContain("다시 시도했지만 읽지 못함");
	});

	// V1 #821 (7218940e9) and #801 (7fe000070): a failure after a successful read keeps its numbers and identifies the more recent failed attempt.
	test("each channel's previous counts and last attempt stay distinct when a later sync fails", () => {
		for (const listed of [0, 1, 17, 99])
			for (const added of [0, listed]) {
				for (const hoursLater of [1, 3, 12]) {
					const syncedAt = "2026-01-01T00:00:00.000Z";
					const attemptedAt = new Date(
						Date.parse(syncedAt) + hoursLater * 3_600_000,
					).toISOString();
					const row = syncStateLine(
						status({
							syncedAt,
							attemptedAt,
							listed,
							added,
							errors: [{ scope: "sync", reason: "network" }],
						}),
						false,
					);
					expect(row).toContain(`영상 ${listed}개, 새 영상 ${added}개`);
					expect(row).toContain("다시 시도했지만 읽지 못함");
					const current = syncStateLine(
						status({ syncedAt: attemptedAt, attemptedAt, listed, added }),
						false,
					);
					expect(current).not.toContain("다시 시도했지만 읽지 못함");
				}
			}
	});

	test("a channel that is syncing says so before anything else", () => {
		expect(
			syncStateLine(status({ attemptedAt: "2026-11-24T09:00:00.000Z" }), true),
		).toBe("읽는 중...");
	});

	test("the next line gives the daemon's next time, for Instagram as for the others, or says the timer is off", () => {
		for (const platform of ["youtube", "tiktok", "instagram"] as const)
			expect(
				syncNextLine(
					status({ platform, nextAutoAt: "2026-11-24T15:00:00.000Z" }),
				),
			).toContain("다음 자동 동기화");
		expect(syncNextLine(status({ nextAutoAt: null }))).toContain("꺼져 있음");
		expect(
			syncNextLine(status({ platform: "instagram", nextAutoAt: null })),
		).not.toContain("누를 때만");
	});
});

describe("a channel's button", () => {
	const idle = { running: false, pressing: false, connected: true };

	test("YouTube and TikTok say what they read and that the daemon repeats it", () => {
		const b = syncButton(status(), idle);
		expect(b.label).toBe("동기화");
		expect(b.disabled).toBe(false);
		expect(b.hint).toContain(`${CHANNEL_SYNC_INTERVAL_HOURS}시간마다`);
		expect(CHANNEL_SYNC_INTERVAL_HOURS).toBe(6);
	});

	test("Instagram has the same label and says the same about the timer, with the request bound as a plain hint from the core's own numbers", () => {
		const b = syncButton(status({ platform: "instagram" }), idle);
		// the bound is the parts together: the list and the followers, the newest reels, the older posts that never had
		// insights (a reel's worth each, the worst case), the account's insights, and the two asks again for a refused field
		expect(INSTAGRAM_SYNC_REQUESTS_MAX).toBe(
			2 +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL * INSTAGRAM_SYNC_INSIGHTS_MAX +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL *
					INSTAGRAM_BACKFILL_MEDIA_PER_SYNC +
				INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
				INSTAGRAM_SYNC_FALLBACK_REQUESTS +
				INSTAGRAM_SYNC_COMMENTS_MAX,
		);
		expect(b.label).toBe("동기화");
		expect(b.hint).toContain(`${CHANNEL_SYNC_INTERVAL_HOURS}시간마다`);
		expect(b.hint).not.toContain("누를 때만");
		// the words are built from the core's numbers, not typed
		expect(b.hint).toContain(`최대 ${INSTAGRAM_SYNC_REQUESTS_MAX}번 묻습니다`);
		expect(b.hint).toContain(
			`릴스마다 ${INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL}회, 최대 ${INSTAGRAM_SYNC_INSIGHTS_MAX}개`,
		);
		expect(b.hint).toContain(
			`옛 게시물 최대 ${INSTAGRAM_BACKFILL_MEDIA_PER_SYNC}개, 계정 인사이트 ${INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS}회`,
		);
		expect(b.disabled).toBe(false);
		// the other two do not mention Instagram's bound
		expect(syncButton(status(), idle).hint).not.toContain("Instagram");
	});

	// V1 #945, ab306bba1: busy channel requests keep the existing operation from being submitted a second time.
	test("sync is available only for an idle connected channel, across all button states", () => {
		for (const running of [true, false])
			for (const pressing of [true, false])
				for (const connected of [true, false]) {
					expect(
						syncButton(status(), { ...idle, running, pressing, connected })
							.disabled,
					).toBe(running || pressing || !connected);
				}
	});

	test("it cannot be pressed while the channel syncs, while another press waits, or without a connection", () => {
		expect(syncButton(status(), { ...idle, running: true }).disabled).toBe(
			true,
		);
		expect(syncButton(status(), { ...idle, pressing: true }).disabled).toBe(
			true,
		);
		const off = syncButton(status(), { ...idle, connected: false });
		expect(off.disabled).toBe(true);
		expect(off.hint).toContain("연결이 필요");
	});
});

describe("what a press says", () => {
	const answer = (results: ChannelSyncResult[]): ChannelSyncAnswer => ({
		ok: true,
		results,
	});

	test("counts the channels read and the new videos, and names what failed or was skipped", () => {
		expect(
			syncNotice(
				answer([
					result({ added: 2 }),
					result({ channelId: "tt", status: "partial", added: 1 }),
				]),
			),
		).toBe("2개 채널을 읽었습니다. 새 영상 3개");
		const mixed = syncNotice(
			answer([
				result({ added: 0 }),
				result({ channelId: "tt", status: "failed", added: 0 }),
				result({ channelId: "tt2", status: "skipped", added: 0 }),
			]),
		);
		expect(mixed).toContain("1개 채널을 읽었습니다");
		expect(mixed).toContain("읽지 못한 채널 1개");
		expect(mixed).toContain("건너뜀 1개");
		expect(mixed).not.toContain("누를 때만");
		expect(syncNotice(answer([result({ status: "failed" })]))).toContain(
			"읽은 채널이 없습니다",
		);
	});

	test("a press on the chosen channel's row makes no line above, whatever it read (#2657)", () => {
		const full = answer([result({})]);
		expect(saidAfter(null, full, "yt-main")).toBeNull();
		// pressed on a failed row of 모든 채널, which leaves with the failure, or with the toolbar's button
		expect(saidAfter(null, full)?.text).toBe(
			"1개 채널을 읽었습니다. 새 영상 1개",
		);
		// a part or all not read, or skipped: the row says that too, and a line above would push its button down
		for (const status of ["partial", "failed", "skipped"] as const) {
			const press = answer([result({ status })]);
			expect(saidAfter(null, press, "yt-main"), status).toBeNull();
			expect(saidAfter(null, press)?.text, status).toBe(syncNotice(press));
			expect(saidAfter(null, press)?.unread, status).toEqual(
				status === "partial" ? [] : ["yt-main"],
			);
		}
		// an earlier line stays where it is, unless it says this channel was not read
		const earlier = saidAfter(null, answer([result({ channelId: "tt" })]));
		expect(saidAfter(earlier, full, "yt-main")).toBe(earlier);
		const skipped = saidAfter(null, answer([result({ status: "skipped" })]));
		expect(saidAfter(skipped, full, "yt-main")).toBeNull();
		const again = answer([result({ status: "failed" })]);
		expect(saidAfter(skipped, again, "yt-main")).toBe(skipped);
	});

	// 1ecfa56ef: saved diagnostics identify each field group in Korean and distinguish a missing permission from unsupported fields.
	test("stored field-read reasons give the corresponding Korean explanation for each request", () => {
		for (const [scope, label] of [
			["videos_fields", "영상 목록의 추가 필드"],
			["followers_fields", "팔로워 수 요청의 추가 필드"],
		] as const) {
			for (const [reason, description] of [
				["fields_rejected", "서비스가 거절해 빼고 읽음"],
				["scope_missing", "권한 없음(다시 연결)"],
			] as const) {
				expect(syncErrorText({ scope, reason })).toBe(
					`${label}: ${description}`,
				);
			}
		}
	});
	test("an error is words, never the service's code", () => {
		expect(syncErrorText({ scope: "followers", reason: "scope_missing" })).toBe(
			"팔로워 수: 권한 없음(다시 연결)",
		);
		expect(
			syncErrorText({ scope: "sync", reason: "token_rejected" }),
		).toContain("다시 연결");
		// a request the service refused for the added fields (#1766) is said in words too
		const resent = syncErrorText({
			scope: "videos_fields",
			reason: "fields_rejected",
		});
		expect(resent).toBe("영상 목록의 추가 필드: 서비스가 거절해 빼고 읽음");
		expect(resent).not.toContain("fields_rejected");
		// every part of a sync the core can name as failed has its own words (#1770), and none is a code
		const scopes = [
			...Object.values(YOUTUBE_INSIGHT_SCOPES),
			...Object.values(INSTAGRAM_INSIGHT_SCOPES),
			"insights_file",
		];
		for (const scope of scopes) {
			expect(SYNC_SCOPE_LABEL[scope]).toBeString();
			expect(syncErrorText({ scope, reason: "bad_request" })).not.toContain(
				scope,
			);
		}
		expect(
			syncErrorText({ scope: "account_engaged", reason: "not_available" }),
		).toContain("반응한 계정");
		// the new-permission reads of #1771 are words too
		expect(syncErrorText({ scope: "reach", reason: "scope_missing" })).toBe(
			"노출 수와 썸네일 클릭률: 권한 없음(다시 연결)",
		);
		expect(syncErrorText({ scope: "revenue", reason: "not_monetized" })).toBe(
			"수익: 파트너 프로그램 채널이 아님",
		);
		expect(syncErrorText({ scope: "comments", reason: "scope_missing" })).toBe(
			"댓글 글: 권한 없음(다시 연결)",
		);
		// a connection made before the permission existed is a note, not a failure: its line says what to do
		expect(syncErrorText({ scope: "reach", reason: "needs_reconnect" })).toBe(
			"노출 수와 썸네일 클릭률: 분석 읽기 권한이 필요합니다. 채널을 다시 연결하세요.",
		);
		expect(isSyncWarning({ reason: "needs_reconnect" })).toBe(false);
		expect(isSyncWarning({ reason: "scope_missing" })).toBe(true);
		const unknown = syncErrorText({ scope: "mystery", reason: "weird_code" });
		expect(unknown).toBe("일부: 읽지 못함");
		expect(unknown).not.toContain("weird_code");
	});
});

describe("the panel", () => {
	const channel = (
		id: string,
		platform: ChannelMetricsRead["platform"],
		patch: Partial<ChannelMetricsRead> = {},
	): ChannelMetricsRead => ({
		id,
		platform,
		name: `Channel ${id}`,
		connected: true,
		withheld: false,
		createdAt: "2026-11-01T00:00:00.000Z",
		summary: { postedVideos: 0, notPublic: 0, observedAt: null },
		observedAt: null,
		errors: [],
		records: [],
		...patch,
	});
	const state: ChannelSyncState = {
		channels: [
			status({
				channelId: "yt",
				attemptedAt: "2026-11-24T09:00:00.000Z",
				syncedAt: "2026-11-24T09:00:00.000Z",
				listed: 4,
				added: 1,
				errors: [{ scope: "followers", reason: "scope_missing" }],
				nextAutoAt: "2026-11-24T15:00:00.000Z",
			}),
			status({
				channelId: "ig",
				platform: "instagram",
				nextAutoAt: "2026-11-24T15:00:00.000Z",
			}),
		],
		running: [],
		timer: true,
		interval_ms: 6 * 3_600_000,
		retry_ms: 3_600_000,
	};
	const control = (
		patch: Partial<ChannelSyncControl> = {},
	): ChannelSyncControl => ({
		state,
		pressed: null,
		notice: null,
		error: null,
		sync: async () => {},
		...patch,
	});
	const render = (
		channels: ChannelMetricsRead[],
		patch: Partial<ChannelSyncControl> = {},
		single = false,
	) =>
		renderToStaticMarkup(
			createElement(ChannelSyncPanel, {
				channels,
				control: control(patch),
				single,
			}),
		);

	test("the 전체 view lists only a channel that needs attention, with its error in words and its own button; a withheld channel gets none", () => {
		const html = render([
			channel("yt", "youtube"),
			channel("ig", "instagram"),
			channel("gone", "youtube", { withheld: true }),
		]);
		expect(html).toContain('data-testid="metrics-sync-yt"');
		expect(html).toContain("팔로워 수: 권한 없음(다시 연결)");
		expect(html).not.toContain("scope_missing");
		expect(html).toContain('data-testid="metrics-sync-button-yt"');
		// the channel that read without a problem has no row there
		expect(html).not.toContain("metrics-sync-ig");
		expect(html).not.toContain("metrics-sync-gone");
		// all well: nothing at all
		expect(
			render([channel("ig", "instagram")], {
				state: { ...state, channels: state.channels.slice(1) },
			}),
		).toBe("");
	});

	test("a chosen channel's row turns from its press on, and a press for it adds no line to the other channels (#2657)", () => {
		const fine = [channel("ig", "instagram")];
		const pressed = render(fine, { pressed: "ig" }, true);
		expect(pressed).toContain("읽는 중...");
		// the chosen channel's line is read out when it changes; the rows of 모든 채널 are not live
		expect(pressed).toContain('role="status"');
		expect(render([channel("yt", "youtube")])).not.toContain('role="status"');
		expect(pressed).toContain('aria-disabled="true"');
		const waiting = render(fine, { state: { ...state, queued: ["ig"] } }, true);
		expect(waiting).toContain("동기화 대기 · ");
		expect(waiting).not.toContain("읽는 중...");
		expect(waiting).toContain("<svg");
		// the panel above lists the others: a press for a channel it does not list is not its news
		expect(render([channel("yt", "youtube")], { pressed: "ig" })).not.toContain(
			"동기화 요청 중",
		);
		expect(render([channel("yt", "youtube")], { pressed: "yt" })).toContain(
			"동기화 요청 중",
		);
	});

	test("a page that only reads says the same and has no button (#2520)", () => {
		const html = renderToStaticMarkup(
			createElement(ChannelSyncPanel, {
				channels: [channel("yt", "youtube")],
				control: control(),
				single: true,
				readOnly: true,
			}),
		);
		expect(html).toContain("팔로워 수: 권한 없음(다시 연결)");
		expect(html).toContain("다음 자동 동기화");
		expect(html).not.toContain("<button");
	});

	test("under a bar that says how far a sync is, the page keeps the rows and leaves out that line (#2719)", () => {
		const props = {
			channels: [channel("yt", "youtube"), channel("ig", "instagram")],
			control: control({ pressed: SYNC_ALL }),
			single: false,
		};
		const said = (inBar: boolean) =>
			renderToStaticMarkup(
				createElement(ChannelSyncPanel, { ...props, inBar }),
			);
		expect(said(false)).toContain("metrics-sync-progress");
		expect(said(true)).not.toContain("metrics-sync-progress");
		expect(said(true)).toContain("팔로워 수: 권한 없음(다시 연결)");
	});

	test("a chosen channel always gets its row: the line, the next automatic sync and its own button, and no press-only line", () => {
		const ig = render([channel("ig", "instagram")], {}, true);
		expect(ig).toContain('data-testid="metrics-sync-ig"');
		expect(ig).toContain('data-testid="metrics-sync-button-ig"');
		expect(ig).toContain("다음 자동 동기화");
		expect(ig).not.toContain("누를 때만");
		const gone = render(
			[channel("gone", "youtube", { withheld: true })],
			{},
			true,
		);
		expect(gone).toBe("");
		// the v1 import time is on the chosen channel's row only when given
		const imported = renderToStaticMarkup(
			createElement(ChannelSyncPanel, {
				channels: [channel("ig", "instagram")],
				control: control(),
				single: true,
				importedAt: "2026-11-15T00:00:00.000Z",
			}),
		);
		expect(imported).toContain('data-testid="metrics-imported-at"');
		expect(ig).not.toContain("metrics-imported-at");
	});

	test("a line that only says to connect again is listed with the way to the settings but is no warning", () => {
		const noted: ChannelSyncState = {
			...state,
			channels: state.channels.map((c) => ({
				...c,
				errors:
					c.channelId === "yt"
						? [{ scope: "reach", reason: "needs_reconnect" }]
						: [],
			})),
		};
		const html = render(
			[channel("yt", "youtube"), channel("ig", "instagram")],
			{
				state: noted,
			},
		);
		expect(html).toContain(
			"노출 수와 썸네일 클릭률: 분석 읽기 권한이 필요합니다. 채널을 다시 연결하세요.",
		);
		expect(html).not.toContain("is-warned");
		expect(html).toContain("게시 채널 설정");
		// the same channel with a real failure beside it is marked
		const failed: ChannelSyncState = {
			...noted,
			channels: noted.channels.map((c) =>
				c.channelId === "yt"
					? {
							...c,
							errors: [
								...c.errors,
								{ scope: "followers", reason: "scope_missing" },
							],
						}
					: c,
			),
		};
		expect(
			render([channel("yt", "youtube"), channel("ig", "instagram")], {
				state: failed,
			}),
		).toContain("is-warned");
	});

	test("a sync-all press says what runs in one line in the 전체 view, and the rows of a chosen channel say it themselves", () => {
		const channels = [channel("yt", "youtube"), channel("ig", "instagram")];
		const requested = render(channels, { pressed: SYNC_ALL });
		expect(requested).toContain("동기화 요청 중");
		expect(requested).not.toContain("읽는 중...");
		const active = render(channels, {
			pressed: SYNC_ALL,
			state: { ...state, running: ["ig"], queued: ["yt"] },
		});
		expect(active).toContain("1개 채널 읽는 중... · 1개 대기");
		// the listed (failed) channel waits: its button is off and its line says so
		expect(active.match(/aria-disabled="true"/g)?.length).toBe(1);
		expect(active).toContain("동기화 대기 · ");
		const chosen = render(
			[channel("ig", "instagram")],
			{
				pressed: SYNC_ALL,
				state: { ...state, running: ["ig"], queued: [] },
			},
			true,
		);
		expect(chosen).toContain("읽는 중...");
		expect(chosen).not.toContain("동기화 요청 중");
		expect(chosen).toContain('aria-disabled="true"');
	});

	test("the answer and a failure of the press are shown", () => {
		const html = render([channel("yt", "youtube")], {
			notice: "1개 채널을 읽었습니다. 새 영상 1개",
			error: "데몬에 연결할 수 없습니다.",
		});
		expect(html).toContain('data-testid="metrics-sync-notice"');
		expect(html).toContain("새 영상 1개");
		expect(html).toContain('role="alert"');
	});

	test("before the first read of the state a chosen channel's row says it is loading and has no button", () => {
		const html = render([channel("yt", "youtube")], { state: null }, true);
		expect(html).toContain("불러오는 중...");
		expect(html).not.toContain("metrics-sync-button");
	});

	test("a chosen channel's row stops waiting once the read of the state was refused", () => {
		const html = renderToStaticMarkup(
			createElement(ChannelSyncPanel, {
				channels: [channel("yt", "youtube")],
				control: control({ state: null }),
				single: true,
				readFailed: true,
			}),
		);
		expect(html).toContain("동기화 상태를 읽지 못함");
		expect(html).not.toContain("불러오는 중");
		expect(html).not.toContain("<svg");
	});
});

describe("the toolbar (#2197)", () => {
	test("the one button's hint names Instagram's request bound only while an Instagram channel is connected", () => {
		const yt = { platform: "youtube" as const, connected: true };
		const ig = { platform: "instagram" as const, connected: true };
		expect(syncAllHint([yt])).toContain(
			`${CHANNEL_SYNC_INTERVAL_HOURS}시간마다`,
		);
		expect(syncAllHint([yt])).not.toContain("Instagram");
		expect(syncAllHint([yt, ig])).toContain(
			`최대 ${INSTAGRAM_SYNC_REQUESTS_MAX}번 묻습니다`,
		);
		expect(syncAllHint([yt, { ...ig, connected: false }])).not.toContain(
			"Instagram",
		);
	});

	test("the time beside it is the newest read of a channel in view; a withheld channel's does not count", () => {
		const state: ChannelSyncState = {
			channels: [
				status({ channelId: "a", syncedAt: "2026-11-24T09:00:00.000Z" }),
				status({ channelId: "b", syncedAt: "2026-11-25T09:00:00.000Z" }),
			],
			running: [],
			timer: true,
			interval_ms: 6 * 3_600_000,
			retry_ms: 3_600_000,
		};
		const at = (iso: string) =>
			new Date(iso).toLocaleString("ko-KR", {
				month: "numeric",
				day: "numeric",
				hour: "2-digit",
				minute: "2-digit",
			});
		expect(lastSyncLine(null, [])).toBe("불러오는 중...");
		expect(lastSyncLine(null, [], true)).toBe("동기화 상태를 읽지 못함");
		expect(
			lastSyncLine(state, [
				{ id: "a", withheld: false },
				{ id: "b", withheld: false },
			]),
		).toBe(`마지막으로 읽음 ${at("2026-11-25T09:00:00.000Z")}`);
		expect(
			lastSyncLine(state, [
				{ id: "a", withheld: false },
				{ id: "b", withheld: true },
			]),
		).toBe(`마지막으로 읽음 ${at("2026-11-24T09:00:00.000Z")}`);
		expect(lastSyncLine(state, [{ id: "c", withheld: false }])).toBe(
			"아직 동기화하지 않음",
		);
	});

	test("a phone's bar counts the channels a sync still has to read, and says nothing when none runs (#2719)", () => {
		const state = (running: string[], queued: string[]): ChannelSyncState => ({
			channels: [
				status({ channelId: "a", syncedAt: "2026-11-24T09:00:00.000Z" }),
			],
			running,
			queued,
			timer: true,
			interval_ms: 6 * 3_600_000,
			retry_ms: 3_600_000,
		});
		const line = (now: ChannelSyncState | null, pressed: string | null) =>
			phoneSyncLine({ state: now, pressed });
		// none runs: the line is when they were last read (`LastSync`)
		expect(line(null, null)).toBeUndefined();
		expect(line(state([], []), null)).toBeUndefined();
		// the press is on its way: nothing is counted before the daemon says what it reads
		expect(line(state([], []), SYNC_ALL)).toBe("읽는 중");
		expect(line(state(["a"], ["b", "c"]), SYNC_ALL)).toBe("채널 3개 읽는 중");
		// the daemon's own timer, or a press whose answer was lost
		expect(line(state(["a"], []), null)).toBe("채널 1개 읽는 중");
		// one the timer reads while a press waits to read it after that is one channel
		expect(channelsLeft(state(["a"], ["a", "b"]))).toBe(2);
		expect(channelsLeft(null)).toBe(0);
	});

	test("a press whose answer was lost had arrived when the daemon reads, or tried one of its channels since (#2719)", () => {
		const state = (
			tried: Record<string, string | null>,
			running: string[] = [],
			queued: string[] = [],
		): ChannelSyncState => ({
			channels: Object.entries(tried).map(([channelId, attemptedAt]) =>
				status({ channelId, attemptedAt }),
			),
			running,
			queued,
			timer: true,
			interval_ms: 6 * 3_600_000,
			retry_ms: 3_600_000,
		});
		const old = "2026-11-24T09:00:00.000Z";
		const later = "2026-11-24T09:00:07.000Z";
		const before = state({ a: old, b: null });
		expect(pressArrived(before, state({ a: old, b: null }))).toBe(false);
		expect(pressArrived(before, state({ a: later, b: null }))).toBe(true);
		// the first sync of a channel, whether it read anything or not
		expect(pressArrived(before, state({ a: old, b: later }))).toBe(true);
		expect(pressArrived(before, state({ a: old, b: null }, ["a"]))).toBe(true);
		expect(pressArrived(before, state({ a: old, b: null }, [], ["b"]))).toBe(
			true,
		);
		// a press of one channel is not answered by another's
		expect(pressArrived(before, state({ a: later, b: null }), "a")).toBe(true);
		expect(pressArrived(before, state({ a: later, b: null }), "b")).toBe(false);
		// nothing was read as it began: a time is no proof then, it may be the timer's
		expect(pressArrived(null, state({ a: later }))).toBe(false);
		expect(pressArrived(before, null)).toBe(false);
	});

	test("a channel needs attention when a line says what failed or what to do, or when no read of its list ever worked", () => {
		expect(syncNeedsAttention(status())).toBe(false);
		expect(
			syncNeedsAttention(
				status({ errors: [{ scope: "reach", reason: "needs_reconnect" }] }),
			),
		).toBe(true);
		expect(
			syncNeedsAttention(
				status({ attemptedAt: "2026-11-24T09:00:00.000Z", syncedAt: null }),
			),
		).toBe(true);
	});
});

// Where the chosen channel's row stands and what is said where (../src/pages/metrics/lib/sync.ts).
describe("what the page shows of a sync", () => {
	const before = "2026-11-24T08:00:00.000Z";
	const at = "2026-11-24T09:00:00.000Z";
	const fine = status({
		channelId: "ig",
		platform: "instagram",
		attemptedAt: before,
		syncedAt: before,
	});
	/** The state after a read of ig at `attemptedAt` that did not reach the service. */
	const failed = (attemptedAt = at) =>
		state({ ...fine, attemptedAt, errors: [network] });
	const network = { scope: "sync", reason: "network" } as const;
	const state = (
		ig: ChannelSyncStatus = fine,
		patch: Partial<ChannelSyncState> = {},
	): ChannelSyncState => ({
		channels: [ig],
		running: [],
		timer: true,
		interval_ms: 6 * 3_600_000,
		retry_ms: 3_600_000,
		...patch,
	});
	const run = (view: SyncView, ...events: SyncEvent[]) =>
		events.reduce(syncStep, view);
	const read = (next: ChannelSyncState): SyncEvent => ({
		type: "read",
		state: next,
	});
	const unread: SyncEvent = { type: "unread", why: "못 읽음" };
	const choose = (channel?: string): SyncEvent => ({ type: "choose", channel });
	const press: SyncEvent = { type: "press", channel: "ig", ownRow: true };
	const refused: SyncEvent = { type: "refused", why: "거절" };
	const answered = (patch: Partial<ChannelSyncResult> = {}): SyncEvent => ({
		type: "answered",
		answer: {
			ok: true,
			results: [result({ channelId: "ig", attemptedAt: at, ...patch })],
		},
	});
	const notRead = answered({ status: "failed", errors: [network] });
	/** ig chosen, its row under the numbers. */
	const chosen = run(SYNC_VIEW, read(state()), choose("ig"));

	test("a chosen channel's row stands above the numbers only with something to act on (#2657)", () => {
		expect(chosen.above).toBe(false);
		expect(run(SYNC_VIEW, choose("ig")).above).toBe(false);
		expect(run(chosen, choose("new")).above).toBe(false);
		expect(run(SYNC_VIEW, read(failed())).above).toBe(false);
		// a failed read, a failed part, a reconnect
		expect(run(chosen, read(failed())).above).toBe(true);
		for (const reason of ["scope_missing", "needs_reconnect"])
			expect(
				run(
					chosen,
					read(state({ ...fine, errors: [{ scope: "reach", reason }] })),
				).above,
				reason,
			).toBe(true);
		// chosen before the state is read: it goes up when the state says so
		expect(run(SYNC_VIEW, choose("ig"), read(failed())).above).toBe(true);
		// a press, a running or a queued sync does not move the row
		expect(
			run(chosen, read(state(fine, { running: ["ig"], queued: ["ig"] }))).above,
		).toBe(false);
		expect(run(chosen, press).above).toBe(false);
		expect(run(chosen, { type: "press" }).above).toBe(false);
		// one that stands above stays there while the channel is chosen, and another choice lets it go
		const lifted = run(chosen, read(failed()), read(state()));
		expect(lifted.above).toBe(true);
		expect(run(lifted, choose(), choose("ig")).above).toBe(false);
	});

	test("what a press on the row itself brought does not lift it; a later sync from elsewhere does (#2655)", () => {
		// while the press runs, and after it for the read it made
		const running = run(chosen, press, read(failed()));
		expect(running.above).toBe(false);
		const ended = run(running, notRead);
		expect(ended.above).toBe(false);
		expect(run(ended, read(failed())).above).toBe(false);
		// the toolbar's button, or the daemon's timer
		const later = failed("2026-11-24T10:00:00.000Z");
		expect(run(ended, { type: "press" }, read(later)).above).toBe(true);
		expect(run(ended, read(later)).above).toBe(true);
		// another choice starts over, also while the press still runs
		expect(run(ended, choose(), choose("ig")).above).toBe(true);
		const back = run(chosen, press, choose(), choose("ig"));
		expect(back.above).toBe(false);
		expect(run(back, read(failed()), notRead).above).toBe(false);
	});

	test("the answer is said by the pressed row while it is on screen, else above the numbers", () => {
		const skipped = answered({ status: "skipped" });
		expect(syncRowSays(run(chosen, press, skipped))).toContain(
			"건너뛰었습니다",
		);
		expect(run(chosen, press, skipped).notice).toBeNull();
		expect(syncRowSays(run(chosen, press, refused))).toBe("거절");
		expect(syncErrorAbove(run(chosen, press, refused))).toBeNull();
		// gone and back again: on screen
		expect(
			syncRowSays(run(chosen, press, choose(), choose("ig"), refused)),
		).toBe("거절");
		// another choice, 모든 채널 or another channel: no row to say it
		expect(run(chosen, press, choose("new"), skipped).notice?.text).toContain(
			"건너뜀 1개",
		);
		expect(syncRowSays(run(chosen, press, choose("new"), refused))).toBe(
			undefined,
		);
		const left = run(chosen, press, choose());
		expect(run(left, skipped).notice?.text).toContain("건너뜀 1개");
		expect(syncErrorAbove(run(left, refused))).toBe("거절");
		expect(run(left, refused, choose("ig")).above).toBe(false);
		expect(syncRowSays(run(left, refused, choose("ig")))).toBeUndefined();
		// the next press of the toolbar's button takes the row's words and the refusal away
		expect(
			syncRowSays(run(chosen, press, refused, { type: "press" })),
		).toBeUndefined();
		expect(syncErrorAbove(run(left, refused, { type: "press" }))).toBeNull();
	});

	test("a state that cannot be read while the row is pressed makes no line above, until a read succeeds", () => {
		const during = run(chosen, press, unread);
		expect(syncErrorAbove(during)).toBeNull();
		expect(syncRowSays(during)).toBe("못 읽음");
		expect(syncRowSays(run(during, read(state())))).toBeUndefined();
		// after the press: the row keeps saying it and stays where it is, also with errors in the state it has
		const held = run(chosen, press, read(failed()), notRead);
		const stale = run(held, press, unread, refused);
		expect(stale.above).toBe(false);
		expect(syncRowSays(stale)).toBe("거절");
		expect(syncErrorAbove(stale)).toBeNull();
		// the attempt the answer named does not lift the row when a later read brings it
		const unseen = run(chosen, press, unread, notRead);
		expect(run(unseen, read(failed())).above).toBe(false);
		// without that press it is a line above, and it moves to no row
		const elsewhere = run(chosen, unread);
		expect(syncErrorAbove(elsewhere)).toBe("못 읽음");
		expect(syncErrorAbove(run(elsewhere, press, unread))).toBe("못 읽음");
		// another choice: no row, so the line stands above
		expect(syncErrorAbove(run(during, choose()))).toBe("못 읽음");
	});

	test("a reason the daemon could not store is said by the pressed row until the state has that attempt", () => {
		const unstored = run(chosen, press, read(state()), notRead);
		expect(syncRowSays(unstored)).toBe("채널 전체: 서비스에 닿지 못함");
		expect(syncRowSays(run(unstored, read(failed())))).toBeUndefined();
		expect(
			syncRowSays(run(chosen, press, read(failed()), notRead)),
		).toBeUndefined();
		expect(
			syncRowSays(run(chosen, press, answered({ status: "synced" }))),
		).toBeUndefined();
	});
});
