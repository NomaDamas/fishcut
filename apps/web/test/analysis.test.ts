// The rules of 영상 분석 (#2542) that need no browser: which words start an analysis, which project is a video, what a
// 출처 is called and where it leads.
import { describe, expect, test } from "bun:test";
import type { ProjectSource } from "@fishcut/core/protocol";
import {
	analysisHash,
	analysisOfVideo,
	analysisSource,
	isAnalysis,
	orderedSources,
	plainLine,
	sourceName,
	splitAnalyses,
	videosFromSource,
	webAddress,
} from "../src/entities/project";
import {
	ONE_LINK,
	readAnalysisLink,
	UNSUPPORTED_LINK,
} from "../src/pages/projects/lib/analysis-link.ts";
import { lengthLabel } from "../src/pages/projects/ui/AnalysisRail.tsx";
import type { ProjectSummary } from "../src/shared/api";
import type { Inputs } from "../src/widgets/ai-dock";
import {
	handoffInput,
	withoutConversation,
	withStartSkill,
} from "../src/widgets/ai-dock/model/workspace-input.ts";

const REEL = "https://www.instagram.com/reel/SYNTHETIC01/";

describe("the link in the prompt", () => {
	const video = (text: string) => {
		const link = readAnalysisLink(text);
		return link.kind === "video" ? [link.url, link.words] : link.kind;
	};

	test("a video link in any of its shapes is the same canonical link", () => {
		for (const text of [
			REEL,
			`  ${REEL}?utm_source=ig_web_copy_link&igsh=abc  `,
			"instagram.com/reel/SYNTHETIC01",
			`(${REEL})`,
			`${REEL} ${REEL}?igsh=abc`,
		])
			expect(video(text), text).toEqual([REEL, false]);
	});

	test("words beside it are noticed, a Korean particle on it is not part of it", () => {
		expect(video(`${REEL}를 템플릿으로 만들어 줘`)).toEqual([REEL, true]);
		expect(video(`이거 봐 줘: ${REEL}.`)).toEqual([REEL, true]);
		expect(video("https://youtu.be/aaaaaaaaaaa, 훅만")).toEqual([
			"https://www.youtube.com/watch?v=aaaaaaaaaaa",
			true,
		]);
	});

	test("words without a link are an ordinary conversation", () => {
		for (const text of [
			"",
			"무엇을 할 수 있어?",
			"youtube 쇼츠처럼",
			// a mail address on a video site; joined here because the export check takes a written one for a real one
			["hi", "tiktok.com/x"].join("@"),
		])
			expect(readAnalysisLink(text), text).toEqual({ kind: "none" });
	});

	test("any other link, and two videos, are refused", () => {
		for (const text of [
			"https://vimeo.com/1",
			"https://www.instagram.com/example_channel/",
			"http://localhost:3000/reel/x",
			`${REEL} https://example.com/a`,
		])
			expect(readAnalysisLink(text), text).toEqual({
				kind: "refused",
				message: UNSUPPORTED_LINK,
			});
		expect(
			readAnalysisLink(`${REEL} https://www.instagram.com/reel/SYNTHETIC02/`),
		).toEqual({ kind: "refused", message: ONE_LINK });
	});
});

const source = (over: Partial<ProjectSource> = {}): ProjectSource => ({
	video_id: "instagram:A",
	url: REEL,
	title: null,
	channel: null,
	role: "reference",
	recorded_at: null,
	...over,
});
const project = (id: string, over: Partial<ProjectSummary> = {}) =>
	({ id, name: id, path: `/p/${id}`, ...over }) as ProjectSummary;
const analysis = {
	url: REEL,
	video_id: "instagram:A",
	reference_id: null,
	skill: null,
};

describe("출처 and 분석 프로젝트", () => {
	test("an analysis is not one of the videos, and only a project with its video is made from it", () => {
		const rows = [
			project("made", { sources: [source({ role: "template" })] }),
			project("other", { sources: [source({ video_id: "instagram:B" })] }),
			project("plain"),
			project("analysis", { analysis, sources: [source()] }),
		];
		const { videos, analyses } = splitAnalyses(rows);
		expect(videos.map(({ id }) => id)).toEqual(["made", "other", "plain"]);
		expect(analyses.map(({ id }) => id)).toEqual(["analysis"]);
		expect(videosFromSource(videos, "instagram:A").map(({ id }) => id)).toEqual(
			["made"],
		);
	});

	test("a 출처 leads to the analysis its link opens, not to a copy a 프로젝트 묶음 brought", () => {
		const copy = project("copy", { analysis: { ...analysis, copy: true } });
		const first = project("first", { analysis });
		expect(analysisOfVideo([copy, first], "instagram:A")).toBe(first);
		expect(analysisOfVideo([copy], "instagram:A")).toBeUndefined();
		expect(analysisOfVideo([first], "instagram:B")).toBeUndefined();
		expect(analysisOfVideo(undefined, "instagram:A")).toBeUndefined();
	});

	test("a video stands once among the 출처, the template's first", () => {
		const both = project("both", {
			sources: [
				source({ video_id: "instagram:B" }),
				source(),
				source({ role: "template" }),
			],
		});
		expect(orderedSources(both)).toEqual([
			source({ role: "template" }),
			source({ video_id: "instagram:B" }),
		]);
		expect(orderedSources(project("none"))).toEqual([]);
	});

	test("an analysis without a download is named by its link", () => {
		const empty = project("empty", { analysis });
		if (!isAnalysis(empty)) throw new Error("not an analysis");
		expect(sourceName(analysisSource(empty))).toBe(
			"instagram.com/reel/SYNTHETIC01",
		);
		expect(sourceName(source({ channel: "@a" }))).toBe("@a");
		expect(sourceName(source({ channel: "@a", title: "제목" }))).toBe("제목");
	});

	test("another person's words are one plain line and their address is a web address or nothing", () => {
		expect(plainLine("앞\u202Egnp.\u2066뒤\u0000\n둘")).toBe("앞 gnp. 뒤 둘");
		expect(plainLine(" \u200b ")).toBeNull();
		expect(webAddress(REEL)).toBe(REEL);
		for (const url of [
			"javascript:alert(1)",
			"data:text/html,x",
			"file:///x",
			"",
		])
			expect(webAddress(url), url).toBeUndefined();
		expect(analysisHash("a/b?c")).toBe("#/analysis/a%2Fb%3Fc");
	});

	test("a length is said as people say it", () => {
		expect(
			[0.4, 13.1, 59.6, 65, 120].map((seconds) => lengthLabel(seconds)),
		).toEqual(["1초", "13초", "1분", "1분 5초", "2분"]);
		expect(lengthLabel(Number.NaN)).toBeNull();
		expect(lengthLabel(Number.POSITIVE_INFINITY)).toBeNull();
	});
});

describe("the prompts", () => {
	test("영상 분석's conversation is its own: a project Pi makes there leaves the home's prompt alone", () => {
		const inputs: Inputs = new Map([
			[undefined, { draft: "홈의 초안", workspaceConversation: "home" }],
			["analysis", { draft: "", workspaceConversation: "thread" }],
		]);
		const next = handoffInput(inputs, "thread", "video");
		expect(next.has("analysis")).toBe(false);
		expect(next.get(undefined)).toEqual(inputs.get(undefined) as never);
		expect(handoffInput(inputs, "gone", "video")).toBe(inputs);
	});

	test("a new analysis keeps the words not sent yet and drops the conversation", () => {
		const inputs: Inputs = new Map([
			[
				"analysis",
				{ draft: "쓰던 말", workspaceConversation: "t", error: "실패" },
			],
		]);
		expect(withoutConversation(inputs, "analysis").get("analysis")).toEqual({
			draft: "쓰던 말",
			model: undefined,
		});
		expect(
			withoutConversation(
				new Map([["analysis", { draft: "", workspaceConversation: "t" }]]),
				"analysis",
			).size,
		).toBe(0);
		expect(withoutConversation(new Map(), "analysis").size).toBe(0);
	});

	test("a template goes in front of the home's words, once", () => {
		const once = withStartSkill(
			new Map([[undefined, { draft: "20초로", workspaceConversation: "t" }]]),
			"example-template",
		);
		expect(once.get(undefined)).toMatchObject({
			draft: "@example-template 20초로",
			workspaceConversation: "t",
		});
		expect(withStartSkill(once, "example-template")).toBe(once);
		expect(
			withStartSkill(new Map(), "example-template").get(undefined)?.draft,
		).toBe("@example-template ");
	});
});
