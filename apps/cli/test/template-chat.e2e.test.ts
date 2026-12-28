// 영상 분석 in the terminal chat (#2542): `/analysis <link>` goes to the conversation of that video, the agent's 구성 제안 is
// listed there, and `/template` answers it the way the screen's button does. A real daemon, a pseudo terminal, a fake model.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { JUDGEMENT } from "../../../packages/core/test/synthetic-analysis-record.ts";
import { analysisChat, LINK, NAME } from "./analysis-chat.ts";
import { REPO } from "./helpers.ts";

const OTHER = "https://www.youtube.com/shorts/BBBBBBBBBBB";
let t: Awaited<ReturnType<typeof analysisChat>>;

beforeAll(async () => {
	t = await analysisChat("fc-tplchat.");
}, 60_000);
afterAll(async () => {
	await t?.close();
});

test("the terminal opens an analysis, shows what the agent proposes and makes it", async () => {
	t.answers.push("새 영상을 받겠습니다", t.proposal(), "제안했습니다");
	// each line is typed when the prompt is back after the answer to the one before
	const steps: [type: string, answered: string][] = [
		["/template", "만들 구성 제안이 없습니다."],
		["/analysis https://example.com/clip", "analysis project takes the link"],
		[`/analysis ${OTHER}`, "새 영상을 받겠습니다"],
		[`/analysis ${LINK}`, "있던 분석을 엽니다"],
		["구성을 제안해 줘", "/template 템플릿 만들기"],
		["/template", `템플릿을 만들었습니다 @${NAME}`],
		["/template", "만들 구성 제안이 없습니다."],
	];
	let output = "";
	let from = 0;
	let next = 0;
	const terminal = Bun.spawn([join(REPO, "fishcut"), "--yolo"], {
		cwd: REPO,
		env: {
			...process.env,
			...t.env,
			FISHCUT_DATA_DIR: t.daemon.dataDir,
			FISHCUT_SOCKET: t.daemon.socket,
		},
		terminal: {
			data(tty, chunk) {
				output += Buffer.from(chunk).toString("utf8");
				const fresh = output.slice(from);
				const before = steps[next - 1];
				const answered = before ? fresh.indexOf(before[1]) : 0;
				if (answered < 0 || fresh.lastIndexOf("fishcut> ") < answered) return;
				if (next > steps.length) return;
				from = output.length;
				tty.write(`${steps[next]?.[0] ?? "/exit"}\r`);
				next++;
			},
		},
	});
	const timer = setTimeout(() => terminal.kill("SIGKILL"), 40_000);
	try {
		expect(await terminal.exited, output).toBe(0);
	} finally {
		clearTimeout(timer);
	}
	expect(next, output).toBe(steps.length + 1);
	// an analysis conversation has no permission mode (#2572): the terminal says so once, where YOLO ends
	expect(
		output.split("분석 프로젝트의 대화에는 권한 모드가 없습니다."),
	).toHaveLength(2);
	expect(output).toContain(`구성 제안 @${NAME}`);
	expect(output).toContain("5.0-20.0s  근거 쌓기: ");
	// what it installs is read before the command that installs it
	const [before = ""] = output.split("/template 템플릿 만들기");
	for (const text of [
		`이름: ${JUDGEMENT.label}`,
		`소개: ${JUDGEMENT.summary}`,
		`말투: ${JUDGEMENT.tone[1]}`,
		"자료: 근거 문장: 직접 만든 화면 녹화",
		"출처: 합성 시험용 제목",
	])
		expect(before).toContain(text);
	expect(readdirSync(join(t.daemon.dataDir, "skills"))).toContain(NAME);
	// the new analysis got its link as the first message; the one that was there got none
	const words = t.model.requests
		.filter((r) => r.last.role === "user")
		.map((r) => r.last.text);
	expect(words).toEqual([OTHER, "구성을 제안해 줘"]);
}, 60_000);
