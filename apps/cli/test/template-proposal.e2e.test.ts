// From the agent's `template_propose` to the skill a person installs (#2542), through a real daemon, its window port, the
// CLI and Pi with a fake model: nothing is installed before the press, and every way around it is refused.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import type { PiTemplateProposal } from "@fishcut/core/protocol";
import {
	BREAKDOWN,
	JUDGEMENT,
} from "../../../packages/core/test/synthetic-analysis-record.ts";
import { analysisChat, LINK, NAME } from "./analysis-chat.ts";
import { cli, rawRequest } from "./helpers.ts";

const PUBLIC = "https://fishcut-proposal.example";
let t: Awaited<ReturnType<typeof analysisChat>>;
let make: string;
const skillsDir = () => join(t.daemon.dataDir, "skills");
const installed = () =>
	existsSync(skillsDir()) && readdirSync(skillsDir()).includes(NAME);
const press = (id: string, headers?: object) => t.http(make, { id }, headers);
const code = async (answer: ReturnType<typeof press>) => {
	const { status, json } = await answer;
	return [status, json.error?.code];
};

beforeAll(async () => {
	t = await analysisChat("fc-tplprop.", [
		"--port",
		"0",
		"--public-url",
		PUBLIC,
	]);
	make = `/api/projects/${t.project.id}/agent/template`;
}, 60_000);
afterAll(async () => {
	await t?.close();
});

test("a proposal waits for the person, outlives the daemon, and becomes one skill", async () => {
	const { id } = t.project;
	const first = await t.say(id, "구성을 제안해", t.proposal(), "이 구성입니다");
	expect(t.model.requests[0]?.tools).toContain("template_propose");
	expect(first.template_proposal).toEqual({
		id: expect.any(String),
		name: NAME,
		frame: "fullscreen",
		label: JUDGEMENT.label,
		summary: JUDGEMENT.summary,
		card_summary: JUDGEMENT.card_summary,
		tone: JUDGEMENT.tone,
		assets: JUDGEMENT.assets,
		source: { url: LINK, title: "합성 시험용 제목", channel: "합성 채널" },
		steps: JUDGEMENT.structure.map(({ label, rule }, i) => ({
			...([
				{ start_us: 0, end_us: 5_000_000 },
				{ start_us: 5_000_000, end_us: 20_000_000 },
				{ start_us: 20_000_000, end_us: 30_000_000 },
			][i] as object),
			label,
			rule,
		})),
	} as never);
	expect(first.actions?.map((a) => [a.tool, a.status])).toContainEqual([
		"template_propose",
		"done",
	]);
	expect(installed()).toBe(false);

	await t.restart();
	expect((await t.state(id)).template_proposal).toEqual(
		first.template_proposal,
	);

	// the chat has no way to make it: neither the CLI's own commands nor the answer to the proposal
	const oldId = first.template_proposal?.id ?? "";
	for (const argv of [
		["skills", "install", t.root],
		["reference", "template-skill", "ref", "--install"],
		["agent", "template", oldId],
	]) {
		await t.say(id, "직접 설치해", { name: "fishcut_cli", args: { argv } });
		expect(t.toolAnswer(), argv.join(" ")).toMatchObject({ ok: false });
	}
	expect(installed()).toBe(false);

	// a cut the record does not have: the tool refuses and the last proposal stays
	const refused = await t.say(
		id,
		"다시",
		t.proposal({
			cuts: [
				[1, 1],
				[2, 4],
				[5, 9],
			],
		}),
	);
	expect(t.toolAnswer()).toMatchObject({ ok: false, code: "bad_cuts" });
	expect(refused.template_proposal?.id).toBe(oldId);

	const next = await t.say(id, "마무리를 바꿔 줘", t.proposal());
	const newId = next.template_proposal?.id ?? "";
	expect(newId).not.toBe(oldId);
	expect(await code(press(oldId))).toEqual([409, "template_proposal_replaced"]);

	// not this Mac: a proxied request, and the remote address
	expect(await code(press(newId, { "x-forwarded-for": "10.0.0.2" }))).toEqual([
		403,
		"remote_route_forbidden",
	]);
	const body = JSON.stringify({ id: newId });
	const remote = await rawRequest(t.daemon.port, [
		`POST ${make} HTTP/1.1`,
		`Host: ${new URL(PUBLIC).host}`,
		`Origin: ${PUBLIC}`,
		"Content-Type: application/json",
		`Content-Length: ${body.length}`,
		"",
		body,
	]);
	expect([remote.status, remote.body]).toEqual([
		403,
		expect.stringContaining("remote_route_forbidden"),
	]);

	// the review was applied again after the proposal
	t.analyse({
		...BREAKDOWN,
		shots: BREAKDOWN.shots.map((s) => ({
			...s,
			base: { ...s.base, label: "cg_3d" },
		})),
	});
	expect(await code(press(newId))).toEqual([409, "template_analysis_changed"]);
	t.analyse(BREAKDOWN);

	// a skill of that name came in from elsewhere
	mkdirSync(join(skillsDir(), NAME), { recursive: true });
	expect(await code(press(newId))).toEqual([409, "template_name_taken"]);
	rmSync(join(skillsDir(), NAME), { recursive: true });
	expect(installed()).toBe(false);

	// two presses at once make one skill, and no model is asked
	const asked = t.model.requests.length;
	const both = await Promise.all([press(newId), press(newId)]);
	expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
	const done = both.find((r) => r.status === 200)?.json.agent;
	expect(done.template_proposal).toMatchObject({ id: newId, made: true });
	expect(both.find((r) => r.status === 409)?.json.error.code).toBe(
		"template_already_made",
	);
	expect(t.model.requests).toHaveLength(asked);
	expect(installed()).toBe(true);
	const style = JSON.parse(
		readFileSync(
			join(skillsDir(), NAME, "assets/styles", `${NAME}.json`),
			"utf8",
		),
	);
	expect(style.source_video.url).toContain("AAAAAAAAAAA");
	// what was shown is what is installed
	const files = new Bun.Glob("**/*").scanSync({
		cwd: join(skillsDir(), NAME),
		absolute: true,
	});
	const written = [...files]
		.map((file) => readFileSync(file, "utf8"))
		.join("\n");
	const { label, summary, card_summary, steps, tone, assets, source } =
		done.template_proposal as PiTemplateProposal;
	const shown = [
		label,
		summary,
		card_summary,
		...steps.flatMap((step) => [step.label, step.rule]),
		...tone,
		...assets.flatMap(({ use, prefer }) => [use, prefer]),
		...Object.values(source),
	];
	expect(shown).toHaveLength(16);
	expect(shown.filter((text) => !written.includes(text))).toEqual([]);
	const { projects } = (await t.http("/api/projects")).json;
	expect(projects.find((p: { id: string }) => p.id === id).analysis.skill).toBe(
		NAME,
	);

	// the agent learns of it with the next message, and the person sees no message of it; a skill named with @ is read
	const after = await t.say(id, `@${NAME} 확인해 줘`, "확인했습니다");
	const sent = (t.model.requests.at(-1)?.messages ?? []).map((m) =>
		typeof m.content === "string" ? m.content : JSON.stringify(m.content),
	);
	expect(
		sent.filter((text) => text.includes("the user made the template")),
	).toHaveLength(1);
	const catalog =
		sent.find((text) => text.includes("skill catalog (JSON")) ?? "";
	expect(catalog).toContain("selected");
	expect(catalog).toContain("Script style");
	expect(after.messages.some((m) => m.text.includes("Fishcut notice"))).toBe(
		false,
	);
	expect(
		after.messages.findLast((m) => m.role === "user")?.skills_read,
	).toEqual([NAME]);
	expect(after.template_proposal?.made).toBe(true);

	// an installed skill is not replaced
	await t.say(id, "같은 이름으로", t.proposal());
	expect(t.toolAnswer()).toMatchObject({ ok: false, code: "name_taken" });
}, 90_000);

test("the 살펴본 컷 of a turn have the daemon's address of their picture, on this Mac only", async () => {
	const { id } = t.project;
	const looked = await t.say(
		id,
		"컷을 봐 줘",
		t.look(2, 5),
		"두 컷을 봤습니다",
	);
	const path = `/api/projects/${id}/references/${t.reference}/cuts`;
	const cuts = [
		{ cut: 2, url: `${path}/2`, label: "실사" },
		{ cut: 5, url: `${path}/5`, label: "실사" },
	];
	expect(looked.messages.slice(-2)).toEqual([
		{ role: "user", text: "컷을 봐 줘", steps: 1, cuts },
		{ role: "assistant", text: "두 컷을 봤습니다" },
	] as never);
	const picture = (cut: number, headers = {}) =>
		fetch(`${t.daemon.url}${path}/${cut}`, {
			headers: { authorization: `Bearer ${t.daemon.token}`, ...headers },
		});
	const got = await picture(2);
	expect([got.status, got.headers.get("content-type")]).toEqual([
		200,
		"image/jpeg",
	]);
	// the sheet of cut 5 is there and its first frame is not
	expect((await picture(5)).status).toBe(404);
	const remote = await rawRequest(t.daemon.port, [
		`GET ${path}/2 HTTP/1.1`,
		`Host: ${new URL(PUBLIC).host}`,
		"",
		"",
	]);
	expect(remote.status).toBe(403);
});

test("the CLI shows the proposal and answers it; an ordinary project's chat has no such tool", async () => {
	const { id, path } = t.project;
	const { template_proposal: proposal } = await t.say(
		id,
		"새 이름으로",
		t.proposal({ name: "second-look" }),
	);
	const run = (...args: string[]) =>
		cli(t.daemon.dataDir, ["--project", path, ...args], {
			env: t.env,
		});
	const status = await run("agent", "status");
	expect(status.stdout).toContain("Template proposal @second-look");
	expect(status.stdout).toContain("0.0-5.0s  질문 던지기: ");
	// everything it installs comes before the command that installs it
	const [before = "", after] = status.stdout.split(
		`agent template ${proposal?.id}`,
	);
	expect(after).toBeDefined();
	for (const line of [
		`이름: ${JUDGEMENT.label}`,
		`소개: ${JUDGEMENT.summary}`,
		`소개: ${JUDGEMENT.card_summary}`,
		...JUDGEMENT.tone.map((text) => `말투: ${text}`),
		"자료: 근거 문장: 직접 만든 화면 녹화",
		"화면 틀: 전체 화면, 한국어",
		"출처: 합성 시험용 제목",
		"출처: 합성 채널",
		`출처: ${LINK}`,
	])
		expect(before).toContain(`  ${line}\n`);
	const wrong = await run("agent", "template", "no-such-proposal");
	expect(wrong.code).not.toBe(0);
	expect(wrong.stderr).toContain("not the last proposal");
	const made = await run("agent", "template", proposal?.id ?? "");
	expect(made.code, made.stderr).toBe(0);
	expect(made.stdout).toContain("Template proposal @second-look (made)");
	expect(readdirSync(skillsDir())).toContain("second-look");

	const ordinary = (await t.run("create", join(t.root, "ordinary"))).project;
	await t.say(ordinary.id, "안녕");
	expect(t.model.requests.at(-1)?.tools).not.toContain("template_propose");
}, 60_000);
