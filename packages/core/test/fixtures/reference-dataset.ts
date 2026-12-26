// A synthetic reference dataset (glossary 레퍼런스 데이터셋) for tests: made-up authors, numbers and links only. No real
// post, account or source is in this repository (the dataset's own source is named only on the machine that installs it).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SYNTHETIC_ID = "fixture-set-a";
export const SYNTHETIC_COLLECTED_AT = "2026-12-08T13:50:00Z";

export function syntheticManifest(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		schema: "fishcut.reference-dataset",
		version: 1,
		id: SYNTHETIC_ID,
		name: "합성 게시물 묶음 가",
		source: {
			name: "Fixture Source",
			url: "https://source.example/about",
			collected_at: SYNTHETIC_COLLECTED_AT,
		},
		limitations: ["본문은 출처가 200자에서 자른 값이다"],
		count: 0,
		...overrides,
	};
}

const beat = (
	at: string,
	start: number,
	end: number,
	label: string,
	what: string,
	role: string | null,
	devices: string[] = [],
) => ({ at, start_s: start, end_s: end, label, what, role, devices });

/** The valid rows: one or two per platform, each with its own labels and numbers. */
export function syntheticRows(): Record<string, unknown>[] {
	return [
		{
			id: "tiktok:7000000000000000001",
			platform: "tiktok",
			url: "https://www.tiktok.com/@fixture_one/video/7000000000000000001",
			author: "fixture_one",
			community: null,
			text: "합성 틱톡 글 하나. 화장품 이야기\n둘째 줄",
			published_at: "2026-12-01",
			seconds: 31,
			vertical: true,
			metrics: {
				views: 1_000_000,
				likes: 50_000,
				comments: 900,
				shares: 120,
				upvotes: null,
				followers: 10_000,
			},
			rank: 0.99,
			reading: {
				why: "첫 문장이 질문이라 멈춘다",
				hook: "story",
				niche: "beauty",
				topics: ["skin", "routine"],
			},
			beats: [
				beat("0:00-0:05", 0, 5, "Hook", "질문으로 시작", "topic", ["hook"]),
				beat("0:05-0:25", 5, 25, "Body", "순서대로 보여 줌", "payload"),
				beat("0:25-0:31", 25, 31, "Outro", "저장 요청", "cta", ["loop"]),
			],
		},
		{
			id: "tiktok:7000000000000000002",
			platform: "tiktok",
			url: "https://www.tiktok.com/@fixture_two/video/7000000000000000002",
			author: "fixture_two",
			community: null,
			text: "합성 틱톡 글 둘. 적금 이야기",
			published_at: "2026-11-20",
			seconds: 45,
			vertical: true,
			metrics: {
				views: 500_000,
				likes: 20_000,
				comments: 300,
				shares: null,
				upvotes: null,
				followers: 2_000,
			},
			rank: 0.8,
			reading: {
				why: "숫자로 시작한다",
				hook: "question",
				niche: "finance",
				topics: ["saving"],
			},
			beats: [
				beat("0:00-0:03", 0, 3, "Hook", "숫자 제시", "topic", [
					"hook",
					"promise",
				]),
			],
		},
		{
			id: "youtube:aaaaaaaaaaa",
			platform: "youtube",
			url: "https://www.youtube.com/shorts/aaaaaaaaaaa",
			author: "Fixture Channel A",
			community: null,
			text: "합성 유튜브 쇼츠 하나",
			published_at: "2026-11-30",
			seconds: 28,
			vertical: true,
			metrics: {
				views: 2_000_000,
				likes: 80_000,
				comments: 1_500,
				shares: null,
				upvotes: null,
				followers: 100_000,
			},
			rank: 0.95,
			reading: {
				why: "반전이 마지막에 온다",
				hook: "shock",
				niche: "tech",
				topics: ["gadget"],
			},
			beats: [
				beat("0:00-0:04", 0, 4, "Hook", "충격 장면", "topic", ["hook"]),
				beat("0:04-0:24", 4, 24, "Demo", "시연", "demo", ["twist"]),
			],
		},
		{
			id: "youtube:bbbbbbbbbbb",
			platform: "youtube",
			url: "https://www.youtube.com/watch?v=bbbbbbbbbbb",
			author: "Fixture Channel B",
			community: null,
			text: "합성 유튜브 영상 둘, 오래된 글",
			published_at: "2025-06-01",
			seconds: 600,
			vertical: false,
			metrics: {
				views: 30_000,
				likes: 900,
				comments: 40,
				shares: null,
				upvotes: null,
				followers: 5_000,
			},
			rank: 0.5,
			reading: {
				why: "긴 설명 영상",
				hook: "question",
				niche: "tech",
				topics: [],
			},
			beats: [],
		},
		{
			id: "instagram:FixtureAAA1",
			platform: "instagram",
			url: "https://www.instagram.com/reel/FixtureAAA1/",
			author: "fixture_ig",
			community: null,
			text: "합성 인스타 릴스 하나. 화장품",
			published_at: "2026-12-05",
			seconds: 20,
			vertical: true,
			metrics: {
				views: 250_000,
				likes: 12_000,
				comments: 200,
				shares: null,
				upvotes: null,
				followers: 8_000,
			},
			rank: 0.7,
			reading: {
				why: "비포 애프터",
				hook: "story",
				niche: "beauty",
				topics: ["before-after"],
			},
			beats: [
				beat("0:00-0:02", 0, 2, "Hook", "비교 그림", "comparison", ["hook"]),
			],
		},
		{
			// a post, not a reel: the link opens but the row cannot become a candidate
			id: "instagram:FixtureBBB2",
			platform: "instagram",
			url: "https://www.instagram.com/p/FixtureBBB2/",
			author: "fixture_ig",
			community: null,
			text: "합성 인스타 게시물 사진",
			published_at: null,
			seconds: null,
			vertical: null,
			metrics: {
				views: null,
				likes: 300,
				comments: 5,
				shares: null,
				upvotes: null,
				followers: 8_000,
			},
			rank: null,
			reading: null,
			beats: [],
		},
		{
			id: "x:1700000000000000001",
			platform: "x",
			url: "https://x.com/fixture_x/status/1700000000000000001",
			author: "fixture_x",
			community: null,
			text: "합성 엑스 글",
			published_at: "2026-12-02",
			seconds: null,
			vertical: null,
			metrics: {
				views: 90_000,
				likes: 4_000,
				comments: 100,
				shares: 700,
				upvotes: null,
				followers: 1_000,
			},
			rank: 0.6,
			reading: {
				why: "짧은 의견",
				hook: "opinion",
				niche: "tech",
				topics: ["opinion"],
			},
			beats: [],
		},
		{
			id: "reddit:abc123",
			platform: "reddit",
			url: "https://www.reddit.com/r/fixture/comments/abc123/a_made_up_post/",
			author: "fixture_user",
			community: "r/fixture",
			text: "합성 레딧 글",
			published_at: "2026-11-25",
			seconds: null,
			vertical: null,
			metrics: {
				views: null,
				likes: null,
				comments: 80,
				shares: null,
				upvotes: 6_000,
				followers: null,
			},
			rank: 0.4,
			reading: {
				why: "질문과 답",
				hook: "question",
				niche: "finance",
				topics: [],
			},
			beats: [],
		},
		{
			id: "linkedin:fixture-post-1",
			platform: "linkedin",
			url: "https://www.linkedin.com/posts/fixture-post-1",
			author: "Fixture Person",
			community: null,
			text: "합성 링크드인 글",
			published_at: "2026-12-06",
			seconds: null,
			vertical: null,
			metrics: {
				views: null,
				likes: 700,
				comments: 30,
				shares: null,
				upvotes: null,
				followers: 3_000,
			},
			rank: 0.3,
			reading: {
				why: "경력 이야기",
				hook: "story",
				niche: "career",
				topics: [],
			},
			beats: [],
		},
	];
}

/** `count` more TikTok rows with falling views, for paging. */
export function fillerRows(count: number): Record<string, unknown>[] {
	return Array.from({ length: count }, (_, i) => {
		const n = String(7_100_000_000_000_000_000n + BigInt(i));
		return {
			id: `tiktok:${n}`,
			platform: "tiktok",
			url: `https://www.tiktok.com/@filler/video/${n}`,
			author: "filler",
			community: null,
			text: `채움 게시물 ${i}`,
			published_at: "2026-10-15",
			seconds: 15,
			vertical: true,
			metrics: {
				views: 1_000 - i,
				likes: 10,
				comments: 1,
				shares: null,
				upvotes: null,
				followers: 100,
			},
			rank: 0.1,
			reading: { why: "채움", hook: "story", niche: "filler", topics: [] },
			beats: [],
		};
	});
}

/** Lines the installer must not trust: each keeps or loses something, see `dataset.test.ts`. */
export function suspiciousRows(): Record<string, unknown>[] {
	const base = syntheticRows()[0] as Record<string, unknown>;
	return [
		// a link that is not https: the row stays, its link goes
		{
			...base,
			id: "tiktok:7200000000000000001",
			url: "http://www.tiktok.com/@a/video/7200000000000000001",
		},
		// another host
		{
			...base,
			id: "tiktok:7200000000000000002",
			url: "https://evil.example/@a/video/7200000000000000002",
		},
		// a platform host that is only a prefix of another
		{
			...base,
			id: "tiktok:7200000000000000003",
			url: "https://www.tiktok.com.evil.example/@a/video/3",
		},
		// a script link
		{ ...base, id: "tiktok:7200000000000000004", url: "javascript:alert(1)" },
		// a role and devices the vocabulary does not have
		{
			...base,
			id: "tiktok:7200000000000000005",
			beats: [
				beat("0:00-0:05", 0, 5, "Hook", "x", "banana", [
					"hook",
					"bogus",
					"hook",
				]),
			],
		},
		// an id that is not of the platform's shape
		{ ...base, id: "tiktok:not-a-number" },
		{
			...base,
			id: "youtube:short",
			platform: "youtube",
			url: "https://www.youtube.com/watch?v=short",
		},
		// a platform the dataset does not know
		{ ...base, id: "mastodon:1", platform: "mastodon" },
	];
}

/** Writes a dataset folder (`manifest.json`, `rows.jsonl`) and returns its path. */
export function writeSyntheticDataset(
	dir: string,
	options: {
		manifest?: Record<string, unknown>;
		rows?: Record<string, unknown>[];
		/** Lines written as they are, after the rows. */
		rawLines?: string[];
	} = {},
): string {
	mkdirSync(dir, { recursive: true });
	const rows = options.rows ?? syntheticRows();
	writeFileSync(
		join(dir, "manifest.json"),
		JSON.stringify(
			syntheticManifest({ count: rows.length, ...options.manifest }),
		),
	);
	writeFileSync(
		join(dir, "rows.jsonl"),
		`${[...rows.map((r) => JSON.stringify(r)), ...(options.rawLines ?? [])].join("\n")}\n`,
	);
	return dir;
}
