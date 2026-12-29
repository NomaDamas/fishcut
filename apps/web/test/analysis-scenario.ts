// What the tests of 영상 분석 (#2542) share: a daemon and a browser of their own, and a Pi that answers with canned words
// or, given `answer`, the daemon's own Pi with a fake model behind it.
// Everything about a project is the daemon's own answer: it makes the 분석 프로젝트 of a link, reads a video's 출처 from
// its document (a template skill made from a video, a reference with a link) and records the skill installed from an
// analysis. Nothing asks a site or a model for anything: the only video is generated here.
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG, ffmpegCache } from "@fishcut/core/ffmpeg";
import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import { $ } from "bun";
import type { Page } from "playwright";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { startFakeModel } from "../../../scripts/proof/e2e/fake-model.ts";
import { buildWeb } from "../build.ts";

export const REEL = "https://www.instagram.com/reel/SYNTHETIC01/";

/** The facts a download keeps on a reference (and a template skill on its source video). */
export interface VideoFacts {
	/** The link as a person shares it; the daemon canonicalises it. */
	url: string;
	title?: string;
	channel?: string;
}
export const FACTS: VideoFacts = {
	url: `${REEL}?igsh=tracking`,
	title: "예시 릴스",
	channel: "@example_channel",
};

const MODEL = { id: "fixture/model-a", label: "테스트 모델 A" };

/**
 * The failures a page may not have met: an opened analysis whose video is no 후보 yet reads its 내 메모 and is answered
 * 404 (#2859), which the browser writes down.
 */
export const unexpected = (errors: readonly string[]) =>
	errors.filter(
		(error) => !/\b404\b.*\/api\/discover\/candidates\/[^/]+$/.test(error),
	);

export async function analysisSetup(
	viewport: { width: number; height: number },
	answer?: Parameters<typeof startFakeModel>[1],
	/** More of the daemon's environment, given the generated video (a fake 내려받기 provider hands it over). */
	env?: (video: string) => Record<string, string>,
) {
	const root = mkdtempSync(join(tmpdir(), "fc-analysis."));
	const web = await buildWeb(join(root, "web"));
	const video = join(root, "ref.webm");
	await makeReferenceFixture(video);
	const model = answer && startFakeModel(join(root, "pi"), answer);
	const daemon = await startDaemon({
		attach: false,
		env: {
			FISHCUT_WEB_DIR: web,
			FISHCUT_PROJECTS_DIR: join(root, "projects"),
			// Pi and the skills of the person running the tests stay out; the pinned FFmpeg does not
			HOME: root,
			FISHCUT_FFMPEG_CACHE: ffmpegCache(),
			PI_CODING_AGENT_DIR: join(root, "pi"),
			PI_OFFLINE: "1",
			// publish records a test writes are read, never sent: no keychain, no service
			FISHCUT_KEY_STORE: "memory",
			FISHCUT_API_FAKE_ONLY: "1",
			...env?.(video),
		},
	});
	const browser = await openBrowser({
		outDir: join(root, "screens"),
		viewport,
	});
	const { page } = browser;
	const close = async () => {
		await browser.close();
		await daemon.stop();
		model?.stop();
		rmSync(root, { recursive: true, force: true });
	};

	const post = (path: string, body: unknown) =>
		daemon.socketJson(path, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	const apply = (id: string, command: object) =>
		post(`/api/projects/${id}/apply`, {
			commands: [command],
			actor: "ai",
			label: "시험 준비",
		});
	const add = async (name: string) => {
		const { project } = (await post("/api/projects/open", {
			create: true,
			name,
		})) as { project: { id: string } };
		return project.id;
	};
	/** A reference video as `reference download` leaves it, without the download. */
	const addReference = async (
		id: string,
		facts: Partial<VideoFacts>,
		file = video,
	) => {
		const { asset } = (await daemon.socketJson(
			`/api/projects/${id}/import?name=ref.webm&as=reference`,
			{
				method: "POST",
				headers: { "content-type": "application/octet-stream" },
				body: Bun.file(file),
			},
		)) as { asset: { props?: object } };
		const { url, ...words } = facts;
		const reference = `reference-${crypto.randomUUID()}`;
		await apply(id, {
			type: "asset.add",
			params: {
				...asset,
				id: reference,
				props: { ...asset.props, ...words, source_url: url },
			},
		});
		return reference;
	};
	/**
	 * The 분석 묶음 a full analysis and a review leave beside a reference, made up. `stills` are the pictures in its
	 * `shots` folder: each is a frame of the generated video.
	 */
	const analyse = async (
		id: string,
		reference: string,
		breakdown: object,
		stills: readonly string[] = [],
	) => {
		const { project, doc } = (await daemon.socketJson(
			`/api/projects/${id}`,
		)) as { project: { path: string }; doc: VideoDocument };
		const dir = join(
			project.path,
			"analysis/references",
			reference,
			"rea-video",
		);
		mkdirSync(join(dir, "shots"), { recursive: true });
		writeFileSync(join(dir, "breakdown.json"), JSON.stringify(breakdown));
		if (stills.length === 0) return;
		// the tools look at pictures of the reference's present file only
		writeFileSync(
			join(dir, "fishcut-run.json"),
			JSON.stringify({
				source_sha256: doc.assets.find((a) => a.id === reference)?.source
					?.sha256,
			}),
		);
		const frame = join(root, "frame.jpg");
		await $`${FFMPEG} -y -loglevel error -i ${video} -frames:v 1 ${frame}`;
		for (const name of stills) copyFileSync(frame, join(dir, "shots", name));
	};
	/** A template skill made from a video, installed the way the CLI does: a copy of a bundled frame under its own name. */
	const installTemplate = async (name: string, facts: VideoFacts) => {
		const dir = join(root, "skills", name);
		const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
		const style = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
		const files = {
			[`frames/${name}.json`]: {
				...frame,
				id: name,
				label: "예시 템플릿",
				default_style: name,
			},
			[`styles/${name}.json`]: {
				...style,
				id: name,
				frame: name,
				source_video: {
					sha256: "0".repeat(64),
					recorded_at: "2026-12-23T00:00:00Z",
					...facts,
				},
			},
		};
		for (const kind of ["frames", "styles"])
			mkdirSync(join(dir, "assets", kind), { recursive: true });
		for (const [path, value] of Object.entries(files))
			writeFileSync(join(dir, "assets", path), JSON.stringify(value));
		writeFileSync(
			join(dir, "SKILL.md"),
			`---\nname: ${name}\ndescription: synthetic template\n---\n`,
		);
		await post("/api/skills/install", { folder: dir });
	};
	const applyTemplate = (id: string, name: string) =>
		apply(id, { type: "frame.apply", params: { frame: name, style: name } });
	const removeTemplate = (name: string) => post("/api/skills/remove", { name });

	/** The links the page asked an analysis for, and the prompts, in order; `unattended` when the page said so (#2572). */
	const opened: string[] = [];
	const prompts: { id: string; text: string; unattended?: true }[] = [];
	page.on("request", (request) => {
		if (
			request.method() === "POST" &&
			new URL(request.url()).pathname === "/api/projects"
		)
			opened.push(request.postDataJSON().analysis.url);
	});

	/** Pi's conversation of each project; "workspace" is the one without a project. */
	const agents = new Map<string, PiAgentState>();
	const agentOf = (id: string): PiAgentState => {
		const state = agents.get(id) ?? {
			messages: [],
			running: false,
			models: [MODEL],
			model: MODEL.id,
			error: null,
		};
		agents.set(id, state);
		return state;
	};
	if (!model) await fakeAgent(page, agentOf, prompts);
	return {
		daemon,
		browser,
		page,
		agentOf,
		opened,
		prompts,
		post,
		add,
		addReference,
		analyse,
		installTemplate,
		applyTemplate,
		removeTemplate,
		close,
	};
}

async function fakeAgent(
	page: Page,
	agentOf: (id: string) => PiAgentState,
	prompts: { id: string; text: string; unattended?: true }[],
) {
	await page.route("**/api/agent/models", (route) =>
		route.fulfill({
			json: {
				ok: true,
				models: [MODEL],
				model: MODEL.id,
				default_permission_mode: "default",
			},
		}),
	);
	await page.route("**/api/agent/workspace/conversations", (route) =>
		route.fulfill({
			json: {
				ok: true,
				agent: { ...agentOf("workspace"), conversation_id: "workspace-1" },
			},
		}),
	);
	await page.route(
		/\/agent(?:\/workspace)?(?:\/(?:prompt|cancel))?(?:\?conversation=[^/]*)?$/,
		async (route) => {
			const path = new URL(route.request().url()).pathname;
			const id = path.startsWith("/api/agent/workspace")
				? "workspace"
				: (path.split("/")[3] as string);
			const state = agentOf(id);
			if (path.endsWith("/prompt")) {
				const { text, unattended } = route.request().postDataJSON() as {
					text: string;
					unattended?: true;
				};
				prompts.push({ id, text, ...(unattended && { unattended }) });
				state.messages.push(
					{ role: "user", text },
					{ role: "assistant", text: `답 ${prompts.length}` },
				);
			}
			await route.fulfill({ json: { ok: true, agent: state } });
		},
	);
}
