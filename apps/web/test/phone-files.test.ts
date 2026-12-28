// The photos and videos of a phone's prompt (#2718): they stay the phone's own until the words are sent, go before the
// words, and come back with them when something did not arrive. A real daemon takes them in phone-files.e2e.test.ts.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
	PI_REQUEST_FILES_MAX,
	type PiAgentState,
	splitRequest,
	withRequestFiles,
} from "@fishcut/core/agent";
import { DaemonError, daemon } from "../src/shared/api/index.ts";
import { plainWords } from "../src/widgets/ai-dock/lib/video-status.ts";
import { useAgentActivity } from "../src/widgets/ai-dock/model/agent-activity.ts";
import {
	filesOnTheirWay,
	type PromptFile,
	saidWith,
	stopFiles,
	withAdded,
	withoutFile,
} from "../src/widgets/ai-dock/model/prompt-files.ts";
import {
	type PromptRequest,
	sendPrompt,
} from "../src/widgets/ai-dock/model/send-prompt.ts";
import {
	type AgentWorkspaceInput,
	afterSent,
	filesGoTo,
	handoffStarted,
	hasDraft,
	type Inputs,
	inputKeyOf,
	startedKeyOf,
} from "../src/widgets/ai-dock/model/workspace-input.ts";
import { runHook } from "./run-hook.ts";

const photo = (name: string) => new File(["x"], name, { type: "image/jpeg" });
const waiting = (...names: string[]): PromptFile[] =>
	names.map((name) => ({ file: photo(name) }));

describe("a request that names its files", () => {
	const files = [
		{ name: "창가 (1).jpg", asset_id: "asset_1a2b3c4d5e6f" },
		{ name: "walk.mov", asset_id: "asset_0f0f0f0f0f0f" },
	];
	test("is read back as the words and the files", () => {
		const text = withRequestFiles("비 오는 날\n창가 영상", files);
		expect(text).toBe(
			"비 오는 날\n창가 영상\n첨부: 창가 (1).jpg (에셋 ID: asset_1a2b3c4d5e6f)\n첨부: walk.mov (에셋 ID: asset_0f0f0f0f0f0f)",
		);
		expect(splitRequest(text)).toEqual({
			text: "비 오는 날\n창가 영상",
			files,
		});
		expect(plainWords(text)).toBe("비 오는 날 창가 영상");
	});
	test("without files is the words as they are", () => {
		for (const text of ["첨부: 이 줄은 말이다", " 앞뒤 빈칸 \n"]) {
			expect(withRequestFiles(text, [])).toBe(text);
			expect(splitRequest(text)).toEqual({ text, files: [] });
		}
	});
});

test("a prompt takes so many files, says so, and gives each back", () => {
	const names = Array.from({ length: PI_REQUEST_FILES_MAX }, (_, n) => `${n}`);
	const full = withAdded({}, names.map(photo));
	expect(full.files).toHaveLength(PI_REQUEST_FILES_MAX);
	expect(full.error).toBeUndefined();
	const over = withAdded(full, [photo("over")]);
	expect(over.files).toEqual(full.files ?? []);
	expect(over.error).toBe("사진과 영상은 10개까지 보낼 수 있습니다.");
	const [first, ...others] = full.files ?? [];
	if (!first) throw new Error("no file");
	expect(withoutFile(full, first)).toEqual({ files: others, error: undefined });
});

const agent: PiAgentState = {
	messages: [],
	running: true,
	conversation_id: "talk",
	models: [],
	model: null,
	error: null,
};
const restores: (() => void)[] = [];
afterEach(() => {
	for (const restore of restores.splice(0)) restore();
});
/** Sends to a daemon of functions, and answers once the request is over. */
function sending(request: Partial<PromptRequest> = {}) {
	const KEY = startedKeyOf("talk");
	const inputs: Inputs = new Map();
	const asked: string[] = [];
	const seen: (string | undefined)[] = [];
	const put = spyOn(daemon, "sendRequestFile").mockImplementation(
		async (conversation, file) => {
			asked.push(`${conversation} takes ${file.name}`);
			return `asset_${file.name.split(".")[0]}`;
		},
	);
	const prompt = spyOn(daemon, "promptAgent").mockImplementation(
		async (_project, text) => {
			asked.push(text);
			return { ok: true, agent };
		},
	);
	restores.push(
		() => put.mockRestore(),
		() => prompt.mockRestore(),
	);
	const over = Promise.withResolvers<AgentWorkspaceInput>();
	const { now, end } = runHook(useAgentActivity);
	restores.push(end);
	const start = (files: readonly PromptFile[], text = "이 사진으로") => {
		// the prompt as it is when the person presses the button
		inputs.set(KEY, { draft: text, files });
		sendPrompt({
			projectId: undefined,
			conversation: "talk",
			inputKey: KEY,
			updateInput: (key, update) => {
				const next = update(inputs.get(key) ?? { draft: "" });
				inputs.set(key, next);
				seen.push(filesOnTheirWay(next));
			},
			text,
			files,
			model: undefined,
			thinkingLevel: undefined,
			activity: {
				...now(),
				end(key) {
					now().end(key);
					over.resolve(inputs.get(KEY) as AgentWorkspaceInput);
				},
			},
			...request,
		});
		return over.promise;
	};
	return { KEY, inputs, asked, seen, put, prompt, start };
}

describe("the files of a new video", () => {
	test("go one after the other before the words, which name them", async () => {
		const { start, asked, seen } = sending();
		const files = waiting("a.jpg", "b.jpg");
		const input = await start(files);
		expect(asked).toEqual([
			"talk takes a.jpg",
			"talk takes b.jpg",
			"이 사진으로\n첨부: a.jpg (에셋 ID: asset_a)\n첨부: b.jpg (에셋 ID: asset_b)",
		]);
		expect(seen).toEqual([
			"첨부 보내는 중 1/2",
			"첨부 보내는 중 2/2",
			undefined,
			undefined,
		]);
		// Pi works on them: the prompt is free for the next words
		expect(input).toMatchObject({ draft: "", sent: "이 사진으로" });
		expect(input.files).toBeUndefined();
		// the conversation shows the pictures themselves, also from the daemon's copy of the words
		expect(saidWith(asked[2] ?? "")).toEqual({
			text: "이 사진으로",
			files: files.map(({ file }) => ({ name: file.name, file })),
		});
	});
	test("come back with the words when one does not arrive, and what has arrived is not sent twice", async () => {
		const first = sending();
		first.put.mockImplementation(async (_talk, file) => {
			if (file.name === "b.heic")
				throw new DaemonError(415, {
					code: "unsupported_media",
					message: "This image or video file could not be read.",
					retryable: false,
					next_command: null,
					next_argv: null,
				});
			return "asset_a";
		});
		const back = await first.start(waiting("a.jpg", "b.heic", "c.jpg"));
		expect(first.prompt).not.toHaveBeenCalled();
		expect(back).toMatchObject({
			draft: "이 사진으로",
			error: "b.heic: 사진이나 영상으로 읽을 수 없는 파일입니다.",
		});
		expect(back.files?.map((one) => [one.file.name, one.assetId])).toEqual([
			["a.jpg", "asset_a"],
			["b.heic", undefined],
			["c.jpg", undefined],
		]);
		expect(back.sentFiles).toBeUndefined();
		for (const restore of restores.splice(0)) restore();

		const again = sending();
		await again.start((back.files ?? []).filter((_, n) => n !== 1));
		expect(again.asked).toEqual([
			"talk takes c.jpg",
			"이 사진으로\n첨부: a.jpg (에셋 ID: asset_a)\n첨부: c.jpg (에셋 ID: asset_c)",
		]);
	});
	test("stop where they are when the person stops them, and nothing is asked of Pi", async () => {
		const { KEY, start, put, prompt } = sending();
		put.mockImplementation(
			(_talk, _file, signal) =>
				new Promise((_, reject) =>
					signal.addEventListener("abort", () => reject(new Error("cut"))),
				),
		);
		expect(stopFiles(KEY)).toBe(false);
		const over = start(waiting("a.jpg", "b.jpg"));
		expect(stopFiles(KEY)).toBe(true);
		const back = await over;
		expect(back).toMatchObject({ draft: "이 사진으로" });
		expect(back.error).toBeUndefined();
		expect(back.files).toHaveLength(2);
		expect(put).toHaveBeenCalledTimes(1);
		expect(prompt).not.toHaveBeenCalled();
		expect(stopFiles(KEY)).toBe(false);
	});
});

test("files on their way are told of the video they go to, or of all that have none yet", () => {
	const [file] = waiting("a.mov");
	if (!file) throw new Error("no file");
	const going: AgentWorkspaceInput = {
		draft: "",
		sent: "이 영상으로",
		sentFiles: [file],
	};
	const there = {
		...going,
		sentFiles: [{ ...file, assetId: "asset_a" }],
	};
	const inputs: Inputs = new Map([
		[startedKeyOf("talk"), going],
		[inputKeyOf("first", undefined), going],
		[inputKeyOf("second", "talk"), going],
		["third", there],
		["fourth", { draft: "아직 쓰는 말", files: [file] }],
	]);
	const to = (projectId: string | undefined, now = inputs) =>
		filesGoTo(now, projectId);
	expect(["first", "second", "third", "fourth"].map((id) => to(id))).toEqual([
		true,
		true,
		false,
		false,
	]);
	expect(to(undefined)).toBe(true);
	expect(to(undefined, new Map([["first", going]]))).toBe(false);
	// the Mac's dock keeps its new conversation under no key
	expect(to(undefined, new Map([[undefined, going]]))).toBe(true);
});

test("files that went with words come back where the words do", () => {
	const sentFiles = waiting("sent.jpg");
	const files = waiting("next.jpg");
	const input = { draft: "다음 말", files, sent: "보낸 말", sentFiles };
	expect(afterSent(input, "다음 말")).toMatchObject({
		draft: "다음 말",
		files,
	});
	expect(afterSent(input, "보낸 말\n다음 말").files).toEqual([
		...sentFiles,
		...files,
	]);
});

test("files that wait for their words are unsent, and go on in the video once it has its project", () => {
	const files = waiting("a.jpg");
	const KEY = startedKeyOf("one");
	const inputs: Inputs = new Map([
		[KEY, { draft: "", files }],
		["video", { draft: "먼저 쓴 글", files: waiting("b.jpg") }],
	]);
	expect(hasDraft(new Map([[KEY, { draft: "", files }]]))).toBe(true);
	expect(hasDraft(new Map([[KEY, { draft: "", sentFiles: files }]]))).toBe(
		true,
	);
	expect(
		hasDraft(
			new Map([
				[KEY, { draft: "", sentFiles: [{ ...files[0], assetId: "asset_a" }] }],
			]) as Inputs,
		),
	).toBe(false);
	expect(hasDraft(inputs, "other")).toBe(false);
	const made = handoffStarted(inputs, "one", "video").get("video");
	expect(made?.files?.map((one) => one.file.name)).toEqual(["b.jpg", "a.jpg"]);
});
