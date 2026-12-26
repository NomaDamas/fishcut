// The old-build banner's decision (#1014): which side is older, from the daemon's start time and the page's build
// time; nothing when the builds are the same or the page carries no build.
import { describe, expect, test } from "bun:test";
import { buildBanner } from "../src/shared/lib/build.ts";

const page = {
	git_sha: "a".repeat(40),
	source_stamp: "1111222233334444",
	built_at: "2026-11-09T09:00:00.000Z",
};

describe("buildBanner", () => {
	test("same build or no embedded build: no banner", () => {
		expect(
			buildBanner({ ...page, started_at: "2026-11-08T22:00:00.000Z" }, page),
		).toBeNull();
		expect(buildBanner({ git_sha: "b".repeat(40) }, undefined)).toBeNull();
	});

	test("a daemon started before the page was built is the old one", () => {
		const b = buildBanner(
			{
				git_sha: "eea5bf72".padEnd(40, "0"),
				source_stamp: "x",
				started_at: "2026-11-08T22:00:00.000Z",
			},
			page,
		);
		expect(b?.older).toBe("daemon");
		expect(b?.text).toContain(
			"데몬이 옛 빌드입니다(데몬 eea5bf72, 화면 aaaaaaaa)",
		);
		expect(b?.text).toContain("stop 명령으로 멈추고");
		expect(b?.text).not.toContain("fishcut");
	});

	// #1812: a CLI of another program folder never restarts the daemon, so the old text ("close the windows and
	// open it again and it restarts") would be false for it. The page cannot know the person's CLI folder; it names
	// the daemon's and says whose CLI restarts it.
	test("an old daemon names its program folder and that only a CLI of that folder restarts it", () => {
		const b = buildBanner(
			{
				git_sha: "eea5bf72".padEnd(40, "0"),
				source_stamp: "x",
				started_at: "2026-11-08T22:00:00.000Z",
				program_root: "/work/fishcut-other",
			},
			page,
		);
		expect(b?.older).toBe("daemon");
		expect(b?.text).toContain(
			"데몬이 옛 빌드입니다(데몬 eea5bf72, 화면 aaaaaaaa)",
		);
		expect(b?.text).toContain("프로그램 폴더 /work/fishcut-other에서 돕니다");
		// no `cli` in the daemon's answer (older than #2351): no command name is guessed
		expect(b?.text).toContain("그 프로그램 폴더의 CLI로 다시 열면");
		expect(b?.text).toContain(
			"다른 프로그램 폴더의 CLI는 다시 띄우지 않고 알리기만 합니다",
		);
		expect(b?.text).toContain("바로 멈추려면 그 CLI의 stop 명령");
		expect(b?.text).not.toContain("`");
	});

	// #2351: the command is named the way the daemon's own program folder names it
	test("a daemon that names its CLI: the banner uses that name, and in fishcut.app the app menu", () => {
		const old = {
			git_sha: "eea5bf72".padEnd(40, "0"),
			source_stamp: "x",
			started_at: "2026-11-08T22:00:00.000Z",
			program_root: "/work/fishcut-other",
		};
		const checkout = buildBanner(
			{ ...old, cli: { name: "./fishcut", menu: null } },
			page,
		);
		expect(checkout?.text).toContain(
			"그 프로그램 폴더의 `./fishcut`로 다시 열면",
		);
		expect(checkout?.text).toContain("바로 멈추려면 `./fishcut stop`");
		expect(checkout?.text).not.toContain("앱 메뉴");
		const app = buildBanner(
			{ ...old, cli: { name: "fishcut", menu: "터미널 명령 설치…" } },
			page,
		);
		expect(app?.text).toContain("바로 멈추려면 `fishcut stop`");
		expect(app?.text).toContain("앱 메뉴 「터미널 명령 설치…」");
		// a wrong `cli` is as good as none
		expect(buildBanner({ ...old, cli: { name: 7 } }, page)?.text).not.toContain(
			"`",
		);
	});

	// #2509: fishcut.app restarts its own daemon when the work ends, so its window asks the person for nothing
	test("in the app's window the app's own old daemon needs no command; a checkout's daemon still does", () => {
		const old = {
			git_sha: "eea5bf72".padEnd(40, "0"),
			source_stamp: "x",
			started_at: "2026-11-08T22:00:00.000Z",
			program_root: "/Applications/fishcut.app/Contents/Resources/fishcut",
		};
		const app = { ...old, cli: { name: "fishcut", menu: "터미널 명령 설치…" } };
		const text = buildBanner(app, page, true)?.text;
		expect(text).toContain("앱이 데몬을 새 빌드로 다시 띄우고");
		expect(text).not.toContain("stop");
		expect(buildBanner(app, page)?.text).toContain("`fishcut stop`");
		const checkout = { ...old, cli: { name: "./fishcut", menu: null } };
		expect(buildBanner(checkout, page, true)?.text).toContain(
			"`./fishcut stop`",
		);
	});

	test("a daemon that reports no program folder (older than #1812) is never restarted by a CLI: stop it", () => {
		for (const program_root of [undefined, "", 7]) {
			const b = buildBanner(
				{
					git_sha: "eea5bf72".padEnd(40, "0"),
					source_stamp: "x",
					started_at: "2026-11-08T22:00:00.000Z",
					program_root,
				},
				page,
			);
			expect(b?.older).toBe("daemon");
			expect(b?.text).toContain("CLI가 다시 띄우지 않습니다");
			expect(b?.text).toContain("그 데몬을 stop 명령으로 멈추고");
			expect(b?.text).not.toContain("다시 열면 새 빌드로 다시 띄웁니다");
		}
	});

	test("the page being old does not mention the daemon's folder", () => {
		const b = buildBanner(
			{
				...page,
				source_stamp: "changed",
				started_at: "2026-11-09T10:00:00.000Z",
				program_root: "/work/fishcut-other",
			},
			page,
		);
		expect(b?.older).toBe("page");
		expect(b?.text).not.toContain("프로그램 폴더");
	});

	test("a daemon started after the page was built: the page is the old one", () => {
		const b = buildBanner(
			{
				...page,
				source_stamp: "changed",
				started_at: "2026-11-09T10:00:00.000Z",
			},
			page,
		);
		expect(b?.older).toBe("page");
		expect(b?.text).toContain("bun apps/web/build.ts");
	});

	test("a dirty tree: same sha, different stamp still shows", () => {
		expect(
			buildBanner(
				{
					...page,
					source_stamp: "dirty",
					started_at: "2026-11-08T00:00:00.000Z",
				},
				page,
			)?.older,
		).toBe("daemon");
	});
});
