// What a phone's pages say and where they go (#2520), without a browser: the line under a video, the order of the lists, the
// place a prompt is about, the address of each page and what comes of words that could not be sent.
import { describe, expect, spyOn, test } from "bun:test";
import type { PiAgentState } from "@fishcut/core/agent";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parsePhoneHash, phoneHash } from "../src/app/phone-router.ts";
import { aiEdit } from "../src/pages/editor/ui/PhoneEditCard.tsx";
import {
	homeTarget,
	homeVideos,
	phoneVideos,
} from "../src/pages/projects/lib/phone-videos.ts";
import {
	findVideos,
	PhoneVideos,
} from "../src/pages/projects/ui/PhoneVideos.tsx";
import {
	daemon,
	type HistoryEntrySummary,
	type ProjectSummary,
} from "../src/shared/api";
import { agoText, minuteText } from "../src/shared/lib";
import {
	versionLabel,
	versionsUnder,
} from "../src/widgets/ai-dock/lib/language-versions.ts";
import {
	splitPlace,
	withPlace,
} from "../src/widgets/ai-dock/lib/place-text.ts";
import {
	videoStarters,
	videoSuggestions,
} from "../src/widgets/ai-dock/lib/starters.ts";
import {
	plainWords,
	videoStatus,
} from "../src/widgets/ai-dock/lib/video-status.ts";
import { useAgentActivity } from "../src/widgets/ai-dock/model/agent-activity.ts";
import { sendPrompt } from "../src/widgets/ai-dock/model/send-prompt.ts";
import {
	type AgentWorkspaceInput,
	draftAfterStop,
	handoffStarted,
	type Inputs,
	inputKeyOf,
	startedKeyOf,
	withoutProjects,
} from "../src/widgets/ai-dock/model/workspace-input.ts";
import { PhoneLocked } from "../src/widgets/ai-dock/ui/PhoneLocked.tsx";
import { runHook, until } from "./run-hook.ts";

const NOW = new Date(2026, 11, 23, 14, 30);
const ago = (minutes: number) =>
	new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe("the line under a video", () => {
	test("says the most urgent thing alone, in the screen's words", () => {
		const talk = {
			updated_at: ago(18),
			last_message: {
				role: "assistant" as const,
				text: "**자막**을 키웠습니다.",
			},
		};
		const paid = {
			id: "a",
			operation: "video.generate" as const,
			model: "fixture/video",
			estimated_usd: 0.4,
			max_cost_usd: 0.6,
		};
		const running = {
			id: "b",
			tool: "command_apply",
			status: "running" as const,
		};
		// an approval stops the work, so it comes before what Pi was doing
		expect(
			videoStatus(
				{
					activity: { pending_approval: paid, action: running },
					talk,
					answered: true,
				},
				NOW,
			),
		).toEqual({ kind: "ask", text: "승인 기다림, 최대 $0.60" });
		// a price nobody knows is not a price of nothing
		const { estimated_usd: _, max_cost_usd: __, ...unpriced } = paid;
		expect(
			videoStatus({ activity: { pending_approval: unpriced } }, NOW).text,
		).toBe("승인 기다림, 영상 만들기");
		expect(
			videoStatus({ activity: { action: running }, talk }, NOW),
		).toMatchObject({ kind: "work" });
		expect(videoStatus({ activity: {}, talk }, NOW).text).toBe("Pi 작업 중");
		expect(videoStatus({ talk, answered: true }, NOW)).toEqual({
			kind: "answer",
			text: "새 답, 자막을 키웠습니다.",
		});
		expect(videoStatus({ talk }, NOW)).toEqual({
			kind: "quiet",
			text: "18분 전, 자막을 키웠습니다.",
		});
		// Pi stopped without an answer: the person's own words are not a new answer
		expect(
			videoStatus(
				{
					talk: { ...talk, last_message: { role: "user", text: "더 크게" } },
					answered: true,
				},
				NOW,
			).kind,
		).toBe("quiet");
		expect(videoStatus({ openedAt: ago(1) }, NOW).text).toBe("1분 전");
		expect(videoStatus({}, NOW).text).toBe("");
	});

	test("shows an answer as one line of words, without its Markdown", () => {
		expect(
			plainWords(
				"## 바꾼 것\n\n- **자막** 24개\n- [원본](https://example.com/a)의 `컷`\n\n> 끝",
			),
		).toBe("바꾼 것 자막 24개 원본의 컷 끝");
		// a sign inside the words is not a mark of a list
		expect(plainWords("3-4초, 5 + 1컷")).toBe("3-4초, 5 1컷");
	});

	test("names a time the way a person would, by this device's day", () => {
		const cases: [string, string | null][] = [
			[ago(0), "방금"],
			// the Mac's clock may be a little ahead of the phone's
			[ago(-2), "방금"],
			[ago(59), "59분 전"],
			[ago(60), "1시간 전"],
			[new Date(2026, 11, 22, 23, 50).toISOString(), "어제"],
			[new Date(2026, 11, 17, 9).toISOString(), "12월 17일"],
			[new Date(2025, 10, 23).toISOString(), "2025. 11. 23."],
			["broken", null],
		];
		for (const [iso, text] of cases) expect(agoText(iso, NOW)).toBe(text);
		// what was done before midnight is hours old at 1 in the morning, not "어제"
		expect(
			agoText(
				new Date(2026, 11, 22, 22).toISOString(),
				new Date(2026, 11, 23, 1),
			),
		).toBe("3시간 전");
		expect(minuteText(83_456_000)).toBe("1:23");
	});
});

const DONE = { done: true, by: "person", override: "done" } as const;
const project = (
	id: string,
	more: Partial<ProjectSummary> = {},
): ProjectSummary =>
	({
		id,
		name: id,
		path: `/p/${id}`,
		opened_at: ago(60),
		...more,
	}) as ProjectSummary;

describe("the lists", () => {
	const nothing = {
		activity: new Map(),
		conversations: null,
		answered: new Set<string>(),
	};

	test("put what needs the person first, then the last opened", () => {
		const projects = [
			project("old", { opened_at: ago(500) }),
			project("new", { opened_at: ago(5) }),
			project("finished", { opened_at: ago(1), done: DONE }),
			project("working", { opened_at: ago(900) }),
			project("asking", { opened_at: ago(1000), done: DONE }),
		];
		const videos = phoneVideos(
			projects,
			{
				...nothing,
				activity: new Map([
					["working", { project_id: "working", conversation_id: "default" }],
					[
						"asking",
						{
							project_id: "asking",
							conversation_id: "default",
							pending_approval: {
								id: "a",
								operation: "speech.synthesize",
								model: "m",
							},
						},
					],
				]),
			},
			NOW,
		);
		expect(videos.map((v) => v.project.id)).toEqual([
			"asking",
			"working",
			"finished",
			"new",
			"old",
		]);
		// a finished video leaves the home, but not while Pi waits for an answer there
		expect(homeVideos(videos).map((v) => v.project.id)).toEqual([
			"asking",
			"working",
			"new",
			"old",
		]);
	});

	// #2656: the order of the Mac's home row, after the ones that need the person
	test("the home puts what was opened in the app first; 모든 영상 keeps the last opened", () => {
		const projects = [
			project("by-cli", { opened_at: ago(1) }),
			project("mine-old", { opened_at: ago(500), app_opened_at: ago(500) }),
			project("mine-new", { opened_at: ago(90), app_opened_at: ago(90) }),
			project("working", { opened_at: ago(900) }),
		];
		const videos = phoneVideos(
			projects,
			{
				...nothing,
				activity: new Map([
					["working", { project_id: "working", conversation_id: "default" }],
				]),
			},
			NOW,
		);
		expect(homeVideos(videos).map((v) => v.project.id)).toEqual([
			"working",
			"mine-new",
			"mine-old",
			"by-cli",
		]);
		expect(videos.map((v) => v.project.id)).toEqual([
			"working",
			"by-cli",
			"mine-new",
			"mine-old",
		]);
		// where no new video can start, the words go to the home's first
		const quiet = phoneVideos(projects, nothing, NOW);
		expect(homeTarget(undefined, quiet, false).id).toBe("mine-new");
	});

	test("keep the video the words were for, whatever becomes of it meanwhile", () => {
		const list = (projects: ProjectSummary[], working?: string) =>
			phoneVideos(
				projects,
				{
					...nothing,
					activity: new Map(
						working
							? [[working, { project_id: working, conversation_id: "default" }]]
							: [],
					),
				},
				NOW,
			);
		const other = project("other", { opened_at: ago(1) });
		const video = project("video", { version_ids: ["v1", "v2"] });
		const draft = project("draft", { version_id: "v2" });
		// it is done, or Pi works in another version of it, which a tap on its card now opens
		for (const [videos, opens] of [
			[list([other, { ...video, done: DONE }]), "video"],
			[list([other, video, draft], "draft"), "draft"],
		] as const) {
			const target = homeTarget("video", videos, true);
			expect(target.id).toBe("video");
			expect(target.video?.open.id).toBe(opens);
		}
		// closed on the Mac: the words go to nothing else in its place
		for (const startsVideo of [true, false])
			expect(homeTarget("video", list([other]), startsVideo)).toEqual({
				id: "video",
				video: undefined,
			});
		// none was chosen: a new one, or the last opened where none can start
		const videos = list([video, other]);
		expect(homeTarget(undefined, videos, true).id).toBeUndefined();
		expect(homeTarget(undefined, videos, false).id).toBe("other");
	});

	test("find a video by its title or its name, in either case", () => {
		const videos = phoneVideos(
			[
				project("a", {
					name: "261223-launch",
					title: ["새로 나온", "Fishcut"],
				}),
				project("b", { name: "고양이 카페" }),
			],
			nothing,
			NOW,
		);
		const found = (words: string) =>
			findVideos(videos, words).map((v) => v.project.id);
		expect(found(" fishcut ")).toEqual(["a"]);
		expect(found("LAUNCH")).toEqual(["a"]);
		expect(found("카페")).toEqual(["b"]);
		expect(found("")).toHaveLength(2);
		expect(found("없는 말")).toEqual([]);
	});
});

test("the place a prompt is about is told in its words and shown apart from them", () => {
	const sent = withPlace("자막이 겹쳐", 45_900_000);
	expect(sent).toBe("(0:45에서) 자막이 겹쳐");
	expect(splitPlace(sent)).toEqual({ place: "0:45에서", text: "자막이 겹쳐" });
	// words of the person's own that only look like one stay as they are
	for (const text of ["(0:45) 자막", "0:45에서 자막", "(0:45에서)자막"])
		expect(splitPlace(text)).toEqual({ text });
});

test("a long video is offered a shorter cut, and more of the same only after an AI's edit", () => {
	expect(videoSuggestions({ duration_us: 30_000_000, edited: false })).toEqual([
		"첫 3초를 더 세게",
		"나레이션을 차분하게",
	]);
	const all = videoSuggestions({ duration_us: 60_000_000, edited: true });
	expect(all[0]).toBe("조금 더 과감하게");
	expect(all).toContain("10초 줄여 줘");
});

test("an empty video begins with a plan, and a language version with the words of its source", () => {
	const from = (language?: string) => ({
		document_id: "a",
		path: "/v/a",
		revision: 3,
		document_hash: "0",
		...(language ? { language } : {}),
	});
	const empty = { tracks: [] };
	const labels = (doc: Parameters<typeof videoStarters>[0]) =>
		videoStarters(doc).map((starter) => starter.label);
	const plan = labels(empty);
	expect(plan.length).toBeGreaterThan(0);
	expect(
		labels({ ...empty, language: "en", derived_from: from("ko") }),
	).toEqual(["대본을 영어로"]);
	// an older source had no language of its own
	expect(labels({ ...empty, language: "en", derived_from: from() })).toEqual([
		"대본을 영어로",
	]);
	// a video in one language, a copy in the language of its source, and a language that has no name here
	expect(labels({ ...empty, language: "en" })).toEqual(plan);
	expect(
		labels({ ...empty, language: "ko", derived_from: from("ko") }),
	).toEqual(plan);
	expect(
		labels({ ...empty, language: "ja", derived_from: from("ko") }),
	).toEqual(plan);
});

test("a language version stands under the last word about the request that made it", () => {
	const en = { project_id: "v", name: "산책 EN", language: "en" };
	const ko = { project_id: "w", name: "산책 KO", language: "ko" };
	const messages: PiAgentState["messages"] = [
		{ role: "user", text: "영어판으로 만들어 줘", language_versions: [en] },
		{ role: "assistant", text: "만드는 중입니다." },
		{ role: "assistant", text: "만들었습니다." },
		{ role: "user", text: "고마워" },
		{ role: "assistant", text: "또 있나요?" },
		// an answer that never came: the request itself is the last word
		{ role: "user", text: "한국어판도", language_versions: [ko] },
	];
	expect(messages.map((_, i) => versionsUnder(messages, i))).toEqual([
		[],
		[],
		[en],
		[],
		[],
		[ko],
	]);
	expect(["en", "ko", "ja"].map(versionLabel)).toEqual([
		"영어판",
		"한국어판",
		"언어판",
	]);
});

test("the edit under an answer is the last one, and only when an AI made it", () => {
	const entry = (
		label: string,
		actor: HistoryEntrySummary["actor"] = "ai",
		group: string | null = null,
	) => ({ label, actor, group }) as HistoryEntrySummary;
	expect(aiEdit(undefined)).toBeUndefined();
	expect(aiEdit({ undo: [], redo: [] })).toBeUndefined();
	expect(
		aiEdit({ undo: [entry("자막 크기"), entry("컷", "human")], redo: [] }),
	).toBeUndefined();
	// one undo takes back a whole group
	expect(
		aiEdit({
			undo: [
				entry("앞 편집"),
				entry("자막 1", "ai", "g"),
				entry("자막 2", "ai", "g"),
			],
			redo: [],
		}),
	).toEqual({ label: "자막 2", more: 1, undone: false });
	expect(
		aiEdit({ undo: [entry("앞 편집")], redo: [entry("자막 크기")] }),
	).toEqual({ label: "자막 크기", more: 0, undone: true });
});

test("every page of a phone has an address that leads back to it", () => {
	for (const route of [
		{ page: "home" },
		{ page: "videos" },
		{ page: "references" },
		{ page: "metrics" },
		{ page: "video", projectId: "편집 1" },
		{ page: "new", conversationId: "0b9d7c1e-3f2a" },
	] as const)
		expect(parsePhoneHash(phoneHash(route))).toEqual(route);
	// a new video has its conversation before it has a page
	for (const home of ["", "#/new"])
		expect(parsePhoneHash(home)).toEqual({ page: "home" });
	// the Mac's address of a video with its AI 작업실 is the video's page here
	expect(parsePhoneHash("#/assistant/a")).toEqual({
		page: "video",
		projectId: "a",
	});
	// a phone has no 영상 분석 (#2542): the address of one analysis is its conversation, and the view itself the home
	expect(parsePhoneHash("#/analysis/a")).toEqual({
		page: "video",
		projectId: "a",
	});
	expect(parsePhoneHash("#/analysis")).toEqual({ page: "home" });
	// an address cut short in the middle of a character names nothing: the home
	for (const cut of ["#/new/%ED%8E", "#/p/%ED%8E", "#/assistant/%"])
		expect(parsePhoneHash(cut)).toEqual({ page: "home" });
});

describe("the tabs of 모든 영상", () => {
	/** What each tab says, with the list as given. */
	const tabs = (rows: ProjectSummary[] | null, error: string | null = null) => {
		const html = renderToStaticMarkup(
			createElement(PhoneVideos, {
				list: { rows, error, read: async () => {} },
				videos: [],
				wall: { find: "", tab: "active" },
				onWall: () => {},
				enter: undefined,
				onBack: () => {},
				onOpen: () => {},
			}),
		);
		return ["active", "done"].map((id) =>
			new RegExp(`data-testid="videos-tab-${id}"[^>]*>(.*?)</button>`)
				.exec(html)?.[1]
				?.replace(/<[^>]*>/g, ""),
		);
	};

	test("say no number while the list is unread, or after its read failed", () => {
		expect(tabs(null)).toEqual(["진행 중", "완료"]);
		expect(tabs(null, "연결할 수 없습니다")).toEqual(["진행 중", "완료"]);
	});

	test("count the list once it is read", () => {
		expect(tabs([])).toEqual(["진행 중 0", "완료 0"]);
	});
});

describe("the words of a video that is still a conversation", () => {
	test("go on in the video's own prompt once it has its project", () => {
		const inputs: Inputs = new Map([
			[startedKeyOf("one"), { draft: "더 짧게" }],
			[startedKeyOf("two"), { draft: "다른 영상의 글" }],
		]);
		const made = handoffStarted(inputs, "one", "video");
		expect([...made]).toEqual([
			[startedKeyOf("two"), { draft: "다른 영상의 글" }],
			["video", { draft: "더 짧게" }],
		]);
		// told twice, by its own page and by the home's list
		expect(handoffStarted(made, "one", "video")).toBe(made);
		// words that are there already stay, before these
		const there = new Map(inputs).set("video", { draft: "먼저 쓴 글" });
		expect(handoffStarted(there, "one", "video").get("video")?.draft).toBe(
			"먼저 쓴 글\n더 짧게",
		);
	});
	test("a stop gives the sent words back, but not over what was typed since", () => {
		expect(draftAfterStop({ draft: "", sent: "고양이 영상" })).toBe(
			"고양이 영상",
		);
		expect(draftAfterStop({ draft: "강아지로", sent: "고양이 영상" })).toBe(
			"강아지로",
		);
	});
});

test("what was typed for a video that left the lists goes with it, and nothing else does", () => {
	const inputs: Inputs = new Map([
		["gone", { draft: "첫 대화의 글" }],
		[inputKeyOf("gone", "talk"), { draft: "둘째 대화의 글" }],
		["version", { draft: "버전의 글" }],
		["stays", { draft: "다른 영상의 글" }],
		[startedKeyOf("gone"), { draft: "아직 대화인 영상의 글" }],
		["phone-home", { draft: "홈의 글" }],
		[undefined, { draft: "새 대화의 글" }],
	]);
	expect([...withoutProjects(inputs, ["gone", "version"]).keys()]).toEqual([
		"stays",
		startedKeyOf("gone"),
		"phone-home",
		undefined,
	]);
	expect(withoutProjects(inputs, ["other"])).toBe(inputs);
});

describe("words sent from the home to a video", () => {
	const send = async (
		answer: typeof daemon.promptAgent,
		more: { unattended?: boolean } = {},
	) => {
		const inputs = new Map<string | undefined, AgentWorkspaceInput>([
			["video", { draft: "이 영상에 쓰던 글" }],
		]);
		const claims = runHook(useAgentActivity);
		const asked = spyOn(daemon, "promptAgent").mockImplementation(answer);
		const request = {
			projectId: "video",
			conversation: undefined,
			inputKey: "video",
			updateInput: (
				key: string | undefined,
				update: (now: AgentWorkspaceInput) => AgentWorkspaceInput,
			) => inputs.set(key, update(inputs.get(key) ?? { draft: "" })),
			text: "홈에서 보낸 글",
			model: "fixture/fast",
			thinkingLevel: undefined,
			keepDraft: true,
			activity: claims.now(),
			...more,
		};
		try {
			expect(sendPrompt(request)).toBe(true);
			expect(inputs.get("video")).toMatchObject({
				draft: "이 영상에 쓰던 글",
				sent: "홈에서 보낸 글",
			});
			// a second press while it is on its way sends nothing
			expect(sendPrompt(request)).toBe(false);
			await until(() => !claims.now().holds("video"), "the end of the send");
			expect(asked).toHaveBeenCalledTimes(1);
		} finally {
			asked.mockRestore();
			claims.end();
		}
		return inputs.get("video");
	};
	const agent: PiAgentState = {
		messages: [],
		running: false,
		models: [],
		model: null,
		error: null,
	};

	test("leave the words that were being written there alone", async () => {
		expect(await send(async () => ({ ok: true, agent }))).toMatchObject({
			draft: "이 영상에 쓰던 글",
			sent: undefined,
			error: undefined,
		});
	});
	test("say when nobody can answer a permission request there, and only then (#2572)", async () => {
		const told: unknown[] = [];
		const answer: typeof daemon.promptAgent = async (...asked) => {
			told.push(asked[5]);
			return { ok: true, agent };
		};
		await send(answer);
		await send(answer, { unattended: true });
		expect(told).toEqual([undefined, true]);
	});
	test("come back into the video's field, before its own, when they did not arrive", async () => {
		const after = await send(async () => {
			throw new Error("연결이 끊겼습니다");
		});
		expect(after?.draft).toBe("홈에서 보낸 글\n이 영상에 쓰던 글");
		expect(after?.error).toContain("연결이 끊겼습니다");
		// sent again, they go to the model they were for
		expect(after?.model).toBe("fixture/fast");
	});
});

// #2726: text alone does not say that something is still going on
test("the check of the AI 작업실 turns an icon beside its words", () => {
	const html = renderToStaticMarkup(
		createElement(PhoneLocked, {
			access: { state: "checking", deviceName: undefined, recheck: () => {} },
		}),
	);
	expect(html).toContain("AI 작업실 확인하는 중");
	expect(html).toContain("<svg");
});
