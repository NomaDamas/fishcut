// The page's own build (embedded by apps/web/build.ts) against the daemon's (#1014). The CLI restarts an idle
// old-build daemon of its own program folder when a window opens; a busy one keeps running (so does one of another
// program folder, #1812), and then this is what tells the person.
//
// The page cannot tell which program folder the person's CLI belongs to (the daemon serves this bundle from its own
// program folder, so a build identity embedded in the bundle would only ever name that same folder, and a packed
// app's bundle is built in a checkout). So the "daemon is old" text names the folder the daemon runs from (the
// `program_root` of its `hello`) and says that only a CLI of that folder restarts it. A daemon whose `hello` has no
// `program_root` predates #1812 and is never restarted by a CLI, so the text says to stop it.
//
// A checkout's daemon makes this bundle match its own build when it starts (apps/server/src/web-sync.ts, #2152), so the
// "page is older" text now shows only when that build failed, when the daemon was given a web folder (FISHCUT_WEB_DIR),
// or with FISHCUT_WEB_SYNC=off. Running `bun apps/web/build.ts` and reloading is the right step in each of them.
import {
	type BuildIdentity,
	buildDifferences,
} from "@fishcut/core/protocol/build";
import { cliCommand, cliMenuNote, parseDaemonCli } from "./cli-hint.ts";

export interface WebBuild extends BuildIdentity {
	/** When `bun apps/web/build.ts` ran (ISO). */
	readonly built_at: string;
}

/** The build this bundle was made from; undefined outside a build (unit tests, a dev server). */
export function webBuild(): WebBuild | undefined {
	try {
		const raw = process.env.FISHCUT_WEB_BUILD;
		return raw ? (JSON.parse(raw) as WebBuild) : undefined;
	} catch {
		return undefined;
	}
}

export interface BuildBannerText {
	/** Which side is older: the daemon (started before this page was built) or this page. */
	readonly older: "daemon" | "page";
	readonly text: string;
}

const short = (sha: string) => sha.slice(0, 8);

const UPDATED_KEY = "fishcut-updated-for";

/**
 * Whether a reload can bring this page to the daemon's build: the first time this window meets that build, yes, and the
 * answer is remembered with `take`. A reload that did not help (the bundle on disk is the old one) is not tried again.
 */
export function pageUpdate(daemon: {
	readonly git_sha?: unknown;
	readonly source_stamp?: unknown;
}): { take(): void } | undefined {
	const build = `${String(daemon.git_sha)}:${String(daemon.source_stamp)}`;
	try {
		if (sessionStorage.getItem(UPDATED_KEY) === build) return undefined;
	} catch {
		return undefined; // nothing can remember the try, so a page that stays old would reload forever
	}
	return { take: () => sessionStorage.setItem(UPDATED_KEY, build) };
}

/**
 * The banner to show, or null when the daemon runs the code this page was built with. Which side is older comes
 * from the times: a daemon started before the page was built loaded older code; otherwise the page is the old one
 * (the server code changed and `apps/web/build.ts` did not run again).
 */
export function buildBanner(
	daemon: {
		readonly git_sha?: unknown;
		readonly source_stamp?: unknown;
		readonly started_at?: unknown;
		readonly program_root?: unknown;
		/** How hints name the CLI (cli-hint.ts); an older daemon sends none. */
		readonly cli?: unknown;
	},
	page: WebBuild | undefined,
	/** The page is in fishcut.app's window, not in a browser. */
	desktop = false,
): BuildBannerText | null {
	if (!page || buildDifferences(daemon, page).length === 0) return null;
	const started = Date.parse(String(daemon.started_at ?? ""));
	const built = Date.parse(page.built_at);
	const daemonSha = typeof daemon.git_sha === "string" ? daemon.git_sha : "?";
	if (Number.isFinite(started) && Number.isFinite(built) && started > built)
		return {
			older: "page",
			text: `화면이 데몬보다 옛 빌드입니다(화면 ${short(page.git_sha)}, 데몬 ${short(daemonSha)}). bun apps/web/build.ts로 다시 빌드한 뒤 새로고침하세요.`,
		};
	const builds = `데몬이 옛 빌드입니다(데몬 ${short(daemonSha)}, 화면 ${short(page.git_sha)}).`;
	// the CLI is named the way the daemon's program folder names it (#2351); an older daemon does not say, and then no
	// name is guessed: the text says "that folder's CLI" and its stop command
	const cli = parseDaemonCli(daemon.cli);
	const note = cliMenuNote(cli);
	const menu = note ? ` (${note})` : "";
	// the app's own daemon (only it names an app menu): the app restarts it when its work ends (#2509)
	if (desktop && note)
		return {
			older: "daemon",
			text: `${builds} 돌던 작업이 끝나고 보내지 않은 글이 없으면 앱이 데몬을 새 빌드로 다시 띄우고 이 창을 다시 잇습니다.`,
		};
	const root = daemon.program_root;
	if (typeof root !== "string" || root === "")
		return {
			older: "daemon",
			text: `${builds} 이 데몬은 자기 프로그램 폴더를 알리지 않는 옛 데몬이라 CLI가 다시 띄우지 않습니다. 하던 일을 마친 뒤 그 데몬을 stop 명령으로 멈추고 새로 여세요.${menu}`,
		};
	return {
		older: "daemon",
		text: `${builds} 이 데몬은 프로그램 폴더 ${root}에서 돕니다. 하던 일을 마치고 창을 모두 닫은 뒤 그 프로그램 폴더의 ${cli ? `\`${cli.name}\`` : "CLI"}로 다시 열면 새 빌드로 다시 띄웁니다. 다른 프로그램 폴더의 CLI는 다시 띄우지 않고 알리기만 합니다. 바로 멈추려면 ${cli ? `\`${cliCommand(cli, "stop")}\`` : "그 CLI의 stop 명령"}${menu}`,
	};
}
