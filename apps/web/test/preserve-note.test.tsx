// What the screen says a disconnect keeps (glossary 보존, 보존 기한; #1769). The e2e step `publish-disconnect` shows the same
// note in a real browser; this renders the components without a daemon, so the words and the numbers are held to the one
// table the daemon reads (`PRESERVE_DAYS`) wherever the screen says them.
import { describe, expect, test } from "bun:test";
import {
	PRESERVE_DAYS,
	YOUTUBE_READ_DAYS,
} from "@fishcut/core/publishing/preserve";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AboutSection } from "../src/pages/settings/ui/AboutSection.tsx";
import { PRIVACY_CONTACT } from "../src/shared/lib/legal.ts";
import {
	PreserveNote,
	preserveSentence,
} from "../src/widgets/publish/ui/PreserveNote.tsx";

const text = (html: string) =>
	html
		.replace(/<[^>]+>/g, "")
		.replace(/&gt;/g, ">")
		.replace(/\s+/g, " ");

// 65538df27: the actual note describes each platform’s preservation period or immediate deletion when account identity is missing.
describe("the note beside 연결 해제", () => {
	test("each service says its own number of days, from the table", () => {
		for (const [platform, days] of Object.entries(PRESERVE_DAYS)) {
			const html = renderToStaticMarkup(
				createElement(PreserveNote, {
					platform,
					hasAccount: true,
					testId: `n-${platform}`,
				}),
			);
			expect(html).toContain(`data-testid="n-${platform}"`);
			expect(text(html)).toContain(`${days}일 동안 보존합니다`);
			expect(text(html)).toContain("같은 계정을 다시 연결하면 이어 붙고");
			expect(text(html)).toContain("다른 계정에는 붙지 않습니다");
			expect(text(html)).toContain(`${days}일이 지나면 지웁니다`);
		}
		expect(preserveSentence("youtube", true)).toContain("7일");
		expect(preserveSentence("tiktok", true)).toContain("30일");
	});

	test("YouTube says the 30-day read rule cuts inside its 7 days; the other services do not", () => {
		expect(preserveSentence("youtube", true)).toContain(
			"읽은 지 30일이 지난 지표는 7일 안에서도 지웁니다",
		);
		expect(preserveSentence("tiktok", true)).not.toContain("읽은 지");
		expect(preserveSentence("instagram", true)).not.toContain("읽은 지");
	});

	test("a channel with no account id is deleted at once, and the note says so", () => {
		for (const platform of Object.keys(PRESERVE_DAYS)) {
			const sentence = preserveSentence(platform, false) ?? "";
			expect(sentence).toContain("바로 지웁니다");
			expect(sentence).not.toContain("보존합니다");
			expect(sentence).toContain("계정 정보가 없어");
		}
	});

	test("a service this build does not know gets no sentence rather than a made-up number", () => {
		expect(preserveSentence("myspace", true)).toBeNull();
		expect(
			renderToStaticMarkup(
				createElement(PreserveNote, {
					platform: "myspace",
					hasAccount: true,
					testId: "n",
				}),
			),
		).toBe("");
	});
});

describe("the privacy policy", () => {
	test("recovery windows match all three services and disclose when cleanup runs", () => {
		const policy = text(renderToStaticMarkup(createElement(AboutSection)));
		expect(policy).toContain(
			`YouTube ${PRESERVE_DAYS.youtube}일, Instagram ${PRESERVE_DAYS.instagram}일, TikTok ${PRESERVE_DAYS.tiktok}일 동안 보존합니다`,
		);
		expect(policy).not.toContain("채널 분석도 바로 지웁니다");
		expect(policy).toContain(
			`읽은 지 ${YOUTUBE_READ_DAYS}일이 지난 지표는 그 안에서도 지웁니다`,
		);
		expect(policy).toContain("Instagram 댓글 글은 보존하지 않습니다");
		expect(policy).toContain(
			"기기가 꺼져 있거나 잠자기 중이면 정리가 늦어질 수 있습니다",
		);
		expect(policy).toContain("계정 정보가 없는 채널의 데이터는 바로 지웁니다");
	});

	test("says who receives the metrics an AI agent reads, in Korean and in English (#2685)", () => {
		const policy = () =>
			text(renderToStaticMarkup(createElement(AboutSection)));
		expect(policy()).toContain(
			"AI 에이전트에게 지표가 필요한 질문이나 일을 맡기면 에이전트가 지표를 읽고, 그 모델의 서비스가 읽은 내용을 받습니다. Fishcut은 토큰을 에이전트에 넘기지 않습니다.",
		);
		// the page's language is `<html lang>`, which there is none of without a browser
		const page = globalThis as { document?: unknown };
		page.document = { documentElement: { lang: "en" } };
		try {
			expect(policy()).toContain(
				"If you give an AI agent a question or task that needs your metrics, it reads them and its model’s service receives what it reads. Fishcut does not pass tokens to agents.",
			);
		} finally {
			delete page.document;
		}
	});

	test("explains Google scopes, link sharing, relay and optional Meta and TikTok access separately", () => {
		const policy = text(renderToStaticMarkup(createElement(AboutSection)));
		for (const phrase of [
			"youtube.upload",
			"youtube.readonly",
			"yt-analytics.readonly",
			"yt-analytics-monetary.readonly",
			"youtube.force-ssl",
			"예약 공개 시각 수정, 자막 추가, 댓글 작성과 검토",
			"drive.file",
			"링크가 있는 모든 사용자",
			"재사용할 때 다시 공유합니다",
			"Drive 연결 해제는 이 기기의 토큰과 계정 정보만 지웁니다",
			"Facebook 사용자 토큰",
			"음원이나 해시태그 검색",
			"video.upload",
			"video.publish",
			"TikTok Business 토큰",
			"인증 중계 서버",
			"세션 쿠키",
			"제한적 사용(Limited Use)",
			PRIVACY_CONTACT,
		])
			expect(policy).toContain(phrase);
		expect(policy).not.toContain("YouTube와 Google에만 보냅니다");
		expect(policy).not.toContain("이 컴퓨터를 떠나지 않습니다");
	});
});
