// 목록에서 빼기 takes a video out with its open versions (#2714): all of them or none, on the Mac and on a phone.
import { afterEach, expect, spyOn, test } from "bun:test";
import { closeVideo } from "../src/entities/project";
import { DaemonError, daemon, type ProjectSummary } from "../src/shared/api";

const project = (id: string, more: Partial<ProjectSummary> = {}) =>
	({ id, name: id, ...more }) as ProjectSummary;
const video = project("video", { version_ids: ["v1", "v2"] });
const rows = [
	video,
	project("first", { version_id: "v1" }),
	project("second", { version_id: "v2" }),
	project("other"),
];
const refusal = (code: string) =>
	new DaemonError(409, {
		code,
		message: code,
		retryable: false,
		next_command: null,
		next_argv: null,
	});

const spies: { mockRestore(): void }[] = [];
/** What the daemon closes, in the order it was asked; `working` are the projects Pi works in. */
function daemonWith(
	working: readonly string[],
	refuse: (id: string) => string | undefined = () => undefined,
	by?: "claude-code",
) {
	const asked: string[] = [];
	const activity = spyOn(daemon, "agentActivity").mockResolvedValue({
		ok: true,
		activity: working.map((project_id) => ({
			project_id,
			conversation_id: "default",
			...(by ? { by } : {}),
		})),
	});
	const close = spyOn(daemon, "closeProject").mockImplementation(async (id) => {
		asked.push(id);
		const code = refuse(id);
		if (code) throw refusal(code);
		return { closed: id };
	});
	spies.push(activity, close);
	return asked;
}
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore();
});

test("the open versions go first, then the video", async () => {
	const asked = daemonWith(["other"]);
	await closeVideo(rows, video);
	expect(asked.slice(0, 2).sort()).toEqual(["first", "second"]);
	expect(asked.slice(2)).toEqual(["video"]);
});

test("while Pi works in the video or in one of its versions nothing goes", async () => {
	for (const working of ["video", "first", "second"]) {
		const asked = daemonWith([working]);
		await expect(closeVideo(rows, video)).rejects.toThrow(
			"Pi가 이 영상이나 이 영상의 버전에서 작업 중입니다.",
		);
		expect({ working, asked }).toEqual({ working, asked: [] });
	}
	daemonWith(["first"], undefined, "claude-code");
	await expect(closeVideo(rows, video)).rejects.toThrow(
		"Claude가 이 영상이나 이 영상의 버전에서 작업 중입니다.",
	);
});

test("one that is out already is no failure: the answer to an earlier press was lost", async () => {
	const asked = daemonWith([], (id) =>
		id === "other" ? undefined : "project_not_open",
	);
	await closeVideo(rows, video);
	expect(asked).toHaveLength(3);
});

test("a refusal is said, and the video stays when one of its versions does", async () => {
	const asked = daemonWith([], (id) =>
		id === "second" ? "pi_agent_busy" : undefined,
	);
	await expect(closeVideo(rows, video)).rejects.toThrow("pi_agent_busy");
	expect(asked).not.toContain("video");
});
