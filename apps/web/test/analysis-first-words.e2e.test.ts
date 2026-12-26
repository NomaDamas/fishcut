// The first words of 영상 분석 without a link (#2542, #2572), without a browser: the page's own code sends them to a real
// daemon whose Pi talks to a fake model. That view shows no 권한 모드 and no permission request, so whatever a person
// saved for new conversations, this one is in the default mode, and so is the video it makes.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import {
	type ModelAnswer,
	startFakeModel,
} from "../../../scripts/proof/e2e/fake-model.ts";
import {
	cleanup,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "../../cli/test/helpers.ts";
import { daemon } from "../src/shared/api";
import { useAgentActivity } from "../src/widgets/ai-dock/model/agent-activity.ts";
import { sendFirstWords } from "../src/widgets/ai-dock/model/start-words.ts";
import type { AgentWorkspaceInput } from "../src/widgets/ai-dock/model/workspace-input.ts";
import { runHook } from "./run-hook.ts";

const SLOT = "analysis";
const root = tempDir("fc-words.");
const answers: ModelAnswer[] = [];
let model: ReturnType<typeof startFakeModel>;
let server: RunningDaemon;
let page: { mockRestore(): void };
/** The requests of the page, as "POST conversations"; one of them can be made to fail. */
const asked: string[] = [];
let broken: string | undefined;

beforeAll(async () => {
	model = startFakeModel(join(root, "pi"), () => answers.shift() ?? "Done.");
	server = await startDaemon(root, {
		HOME: root,
		PI_OFFLINE: "1",
		PI_CODING_AGENT_DIR: join(root, "pi"),
	});
	const real = globalThis.fetch;
	// the page's addresses have no host; everything else goes where it says
	const toDaemon = async (to: string | URL | Request, init?: RequestInit) => {
		if (typeof to !== "string" || !to.startsWith("/")) return real(to, init);
		const name = `${init?.method ?? "GET"} ${to.split("?")[0]?.split("/").at(-1)}`;
		if (name !== "GET workspace") asked.push(name);
		if (name === broken)
			return Response.json(
				{ ok: false, error: { code: "fixture", message: "저장하지 못함" } },
				{ status: 500 },
			);
		return real(server.url + to, {
			...init,
			headers: {
				...(init?.headers as Record<string, string>),
				authorization: `Bearer ${server.token}`,
			},
		});
	};
	page = spyOn(globalThis, "fetch").mockImplementation(
		Object.assign(toDaemon, { preconnect: real.preconnect }),
	);
}, 30_000);
afterAll(async () => {
	page?.mockRestore();
	await server?.stop();
	model?.stop();
	cleanup(root);
});

/** Sends `text` as the view does and answers its input once the request is over. */
async function say(text: string): Promise<AgentWorkspaceInput> {
	const inputs = new Map<string | undefined, AgentWorkspaceInput>();
	const claims = runHook(useAgentActivity);
	const activity = claims.now();
	asked.length = 0;
	const went = sendFirstWords({
		start: async () => undefined,
		draft: text,
		conversation: undefined,
		slot: SLOT,
		model: undefined,
		thinkingLevel: undefined,
		updateInput: (key, update) =>
			void inputs.set(key, update(inputs.get(key) ?? { draft: "" })),
		activity,
		conversationOf: () => undefined,
	});
	expect(went).toBe(true);
	// the claim of `start` ends right before the claim of the prompt begins
	for (let i = 0; i < 500 && (activity.holds(SLOT) || i < 2); i++)
		await Bun.sleep(20);
	expect(activity.holds(SLOT)).toBe(false);
	claims.end();
	return inputs.get(SLOT) ?? { draft: "" };
}

const over = async (
	project: string | undefined,
	conversation?: string,
): Promise<PiAgentState> => {
	for (let i = 0; i < 500; i++) {
		const { agent } = await daemon.getAgent(project, conversation);
		if (!agent.running && !agent.project_running) return agent;
		await Bun.sleep(20);
	}
	throw new Error("the turn did not finish");
};

test("a conversation begun there is in the default mode under a saved YOLO, asks nobody, and its video keeps the mode", async () => {
	await daemon.setDefaultPermissionMode("yolo");
	const secret = join(root, "outside.txt");
	writeFileSync(secret, "outside words");
	answers.push(
		{ name: "read", args: { path: secret } },
		{ name: "project_create", args: { name: "made" } },
		"만들었습니다",
		"이어서 합니다",
	);
	const input = await say("이 파일로 영상을 만들어 줘");
	expect(input.error).toBeUndefined();
	const requests = [...asked];

	const talk = await over(undefined, input.workspaceConversation);
	expect(talk.permission_mode).toBe("default");
	// set before the words go, not after
	expect(requests).toEqual([
		"POST conversations",
		"PUT permission-mode",
		"POST prompt",
	]);
	// nobody can answer in that view: what would ask is declined at once
	const read = model.requests.find((r) => r.last.role === "tool")?.last.text;
	expect(read).toContain("nobody can answer");
	expect(read).not.toContain("outside words");

	// it goes on in the AI 작업실 of the video, where the 권한 단추 shows the mode
	const id = talk.created_project_id;
	if (!id) throw new Error(`no video was made: ${JSON.stringify(talk)}`);
	expect((await over(id)).permission_mode).toBe("default");
	// what the person saved is still theirs
	expect((await daemon.agentModels()).default_permission_mode).toBe("yolo");
}, 60_000);

test("words are not sent while the mode could not be set: they come back with the reason", async () => {
	await daemon.setDefaultPermissionMode("yolo");
	const before = model.requests.length;
	broken = "PUT permission-mode";
	const input = await say("무엇을 할 수 있어?").finally(() => {
		broken = undefined;
	});
	expect(asked).toEqual(["POST conversations", "PUT permission-mode"]);
	expect(input).toMatchObject({
		draft: "무엇을 할 수 있어?",
		sent: undefined,
		error: "저장하지 못함",
	});
	// sent again they start another conversation, never the one whose mode is unknown
	expect(input.workspaceConversation).toBeUndefined();
	expect(model.requests).toHaveLength(before);
}, 30_000);

test("where the daemon tells no mode, the words go as before", async () => {
	const { agent } = await daemon.newAgentConversation(undefined);
	const { permission_mode: _, ...untold } = agent;
	const made = spyOn(daemon, "newAgentConversation").mockResolvedValue({
		ok: true,
		agent: untold,
	});
	const input = await say("무엇을 할 수 있어?").finally(() =>
		made.mockRestore(),
	);
	expect(input.error).toBeUndefined();
	expect(asked).toEqual(["POST prompt"]);
	await over(undefined, input.workspaceConversation);
}, 30_000);
