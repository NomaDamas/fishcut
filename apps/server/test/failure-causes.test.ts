// #2222: the daemon's own sentences keep the cause, and never a secret.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultProviders } from "@fishcut/core/providers";
import { playableImage } from "../src/derived-media.ts";
import { codecAvailability } from "../src/export/encoders.ts";
import { runtimeErrorOf } from "../src/pi-agent.ts";
import { noJsonAnswer } from "../src/pi-production-cli.ts";
import { referenceDownloadJob } from "../src/reference-jobs.ts";
import { installSkill } from "../src/skill-install.ts";
import { readSkills } from "../src/skills.ts";

const root = mkdtempSync(join(tmpdir(), "fc-daemon-causes."));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("an ffmpeg that did not run does not read as an ffmpeg without the codec", () => {
	const reason = (failed: string | null) =>
		codecAvailability(new Set(), failed).find((c) => c.id === "h264")?.reason;
	expect(reason(null)).toBe("이 기기의 ffmpeg에 libx264가 없습니다");
	expect(reason("EACCES")).toBe(
		"이 기기의 ffmpeg를 실행하지 못해 libx264가 있는지 모릅니다 (EACCES)",
	);
});

test("an agent turn that failed says what the model's service said, without the key", () => {
	const said = runtimeErrorOf(
		`401 invalid x-api-key: sk-ant-${"a".repeat(30)} at https://api.example.com/v1?key=SECRETVALUE`,
	);
	expect(said).toContain("Pi 모델 응답을 받지 못했습니다");
	expect(said).toContain("401 invalid");
	expect(said).not.toContain("aaaa");
	expect(said).not.toContain("SECRETVALUE");
	expect(runtimeErrorOf(undefined)).toEndWith("(원인 미확인)");
	// Pi names commands of its own program, which this one does not have
	for (const [pi, left] of [
		[
			"Meta session expired (status 401). Run `/login meta` to sign in again.",
			"(Meta session expired (status 401).)",
		],
		[
			"Credentials may have expired. Run '/login xai' to re-authenticate.",
			"(Credentials may have expired.)",
		],
	] as const)
		expect(runtimeErrorOf(pi)).toEndWith(left);
	expect(runtimeErrorOf("x".repeat(5000)).length).toBeLessThan(400);
});

test("a skill that is not read names the check it did not pass", () => {
	const skill = (name: string, text?: string) => {
		mkdirSync(join(root, "skills", name), { recursive: true });
		if (text !== undefined)
			writeFileSync(join(root, "skills", name, "SKILL.md"), text);
	};
	skill("empty");
	skill("plain", "no header");
	const said = Object.fromEntries(
		readSkills(root).diagnostics.map((d) => [d.name, d.message]),
	);
	expect(said.empty).toBe("Invalid skill directory, file or size: ENOENT.");
	expect(said.plain).toBe(
		"Invalid SKILL.md name or description: Missing frontmatter.",
	);
});

test("a skill that is not installed says why its SKILL.md did not do", () => {
	const source = join(root, "source");
	mkdirSync(source);
	const why = () => {
		try {
			installSkill(join(root, "other"), source);
		} catch (error) {
			return (error as Error).message;
		}
		return "";
	};
	expect(why()).toBe("The folder has no readable SKILL.md (ENOENT).");
	writeFileSync(
		join(source, "SKILL.md"),
		"---\nname: another\ndescription: x\n---\n",
	);
	expect(why()).toBe(
		"SKILL.md needs a name equal to the folder name and a description (Invalid frontmatter: name is not the folder name).",
	);
});

test("the agent's CLI call without an answer: the model is told no raw words, the log has them without secrets", () => {
	const told = noJsonAnswer(1, null, 0, "boom\nAPI_KEY=SECRETVALUE refused\n");
	expect(told.message).toBe(
		"Fishcut CLI did not return a JSON response (exit code 1, 0 bytes).",
	);
	expect(told.log).toContain("boom | API_KEY=<redacted> refused");
	expect(noJsonAnswer(null, "SIGKILL", 3, "").log).toBeUndefined();
});

test("a preview copy that cannot be made names the file and the cause, not its folder", async () => {
	const file = join(root, "broken picture.tiff");
	writeFileSync(file, "not a picture");
	const why = await playableImage(file, join(root, "derived")).then(
		() => "",
		(error: Error) => error.message,
	);
	expect(why).toStartWith(
		"ffmpeg could not make a browser-playable copy of broken picture.tiff (",
	);
	expect(why).not.toContain(root);
	expect(why).not.toEndWith("no output");
});

test("a downloaded reference whose candidate could not be linked is in the project, with a note", () => {
	const url = "https://www.youtube.com/watch?v=abcdefghijk";
	const set = createDefaultProviders();
	const job = { notes: [] as string[] };
	const prepared = referenceDownloadJob(set, () => {
		throw Object.assign(new Error("no space"), { code: "ENOSPC" });
	}).prepare({ dir: root } as never, { url }, { local: true });
	const result = prepared.finish(
		{
			dir: root,
			apply: () => ({ ok: true, changed_ids: ["asset_1"], entry: null }),
		} as never,
		{
			name: "x.mp4",
			path: "references/x.mp4",
			sha256: "a".repeat(64),
			bytes: 1,
			metadata: { duration_us: 1_000_000, width: 2, height: 2 },
			facts: { source_url: url },
			tool: { name: "yt-dlp", version: "1" },
		} as never,
		job as never,
	);
	expect(result).toMatchObject({ reference_id: "asset_1" });
	expect(job.notes).toEqual([
		"the video is in the project, but its discovery candidate does not know it: no space",
	]);
});
