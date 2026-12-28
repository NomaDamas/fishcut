// The production references the in-app Pi can read. Exact public paths here also define the packaged inputs
// and source stamp, so an installed app answers from the same canonical files as a checkout.
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { join, posix } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { FRAMES, STYLES } from "@fishcut/core/templates";

const SKILL = ".agents/skills/fishcut";
const REFERENCES = `${SKILL}/references`;
const CATALOG = "packages/core/templates";
const EXAMPLES = "scripts/proof/fixtures/templates";
const GUIDES = {
	skill: `${SKILL}/SKILL.md`,
	workflow: `${REFERENCES}/WORKFLOW.md`,
	brief: `${REFERENCES}/audience-and-brief.md`,
	"script-outline": `${REFERENCES}/default-script.md`,
	script: `${REFERENCES}/script-fewshot.md`,
	hooks: `${REFERENCES}/hook-types.md`,
	research: `${REFERENCES}/research-and-format.md`,
	assets: `${REFERENCES}/asset-discovery.md`,
	"follow-reference": `${REFERENCES}/follow-reference.md`,
	visuals: `${REFERENCES}/visual-production.md`,
	continuity: `${REFERENCES}/continuity-ledger.md`,
	voice: `${REFERENCES}/voice-and-timing.md`,
	reading: `${REFERENCES}/reading-dictionary.md`,
	audio: `${REFERENCES}/audio-mix.md`,
	emotions: `${REFERENCES}/emotion-combos.md`,
	subtitles: `${REFERENCES}/bilingual-subtitles.md`,
	text: `${REFERENCES}/text-combos.md`,
	"new-frame-style": `${REFERENCES}/new-template.md`,
	review: `${REFERENCES}/batch-review.md`,
	"upload-copy": `${REFERENCES}/upload-copy.md`,
	youtube: `${REFERENCES}/youtube-publish.md`,
	instagram: `${REFERENCES}/instagram-publish.md`,
	tiktok: `${REFERENCES}/tiktok-publish.md`,
	"capcut-draft": `${REFERENCES}/capcut-draft-editing.md`,
	"session-evidence": `${REFERENCES}/session-to-content.md`,
	"short-form-research": `${REFERENCES}/short-form-planning-hook-cta-subtitles.md`,
	stages: "packages/core/project/README.md",
	hyperframes: "packages/core/providers/visual/hyperframes/README.md",
	cli: "apps/cli/README.md",
	commands: "packages/core/commands/README.md",
	"frames-and-styles": `${CATALOG}/README.md`,
	"canvas-layout": `${CATALOG}/guides/frames/canvas/layout.md`,
	"canvas-design": `${CATALOG}/guides/frames/canvas/design.md`,
	"canvas-window": `${CATALOG}/guides/frames/canvas/claude-code-window.md`,
	"tap-skit-shooting": `${CATALOG}/guides/styles/tap-skit/README.md`,
	"sample-provenance": `${EXAMPLES}/README.md`,
	"sample-dev-demo": `${EXAMPLES}/dev-demo--letterbox/project/script_screen.txt`,
	"sample-fact-narration": `${EXAMPLES}/fact-narration--letterbox/project/script_screen.txt`,
	"sample-post-story": `${EXAMPLES}/post-story--letterbox/project/script_screen.txt`,
	"sample-twist-tale": `${EXAMPLES}/twist-tale--letterbox/project/script_screen.txt`,
	"sample-tips": `${EXAMPLES}/tips--post-app/project/script_screen.txt`,
	"sample-explainer": `${EXAMPLES}/explainer--canvas/project/script/lines.json`,
	"sample-hey-claude": `${EXAMPLES}/hey-claude--fullscreen/project/script/lines.json`,
	"sample-what-if": `${EXAMPLES}/what-if--fullscreen/project/script/lines.json`,
	"sample-diagram": `${EXAMPLES}/diagram--manim-dark/project/script/lines.json`,
	"sample-top-list": `${EXAMPLES}/top-list--list-card/project/script/list.json`,
} as const;
const guides = [
	...Object.entries(GUIDES).map(([topic, path]) => ({ topic, path })),
	...FRAMES.map(({ id }) => ({
		topic: `frame-${id}`,
		path: `${CATALOG}/frames/${id}.json`,
	})),
	...STYLES.map(({ id }) => ({
		topic: `style-${id}`,
		path: `${CATALOG}/styles/${id}.json`,
	})),
];
const byPath = new Map<string, string>(
	guides.map(({ topic, path }) => [path, topic]),
);
const byTopic = new Map<string, string>(
	guides.map(({ topic, path }) => [topic, path]),
);
export const PRODUCTION_GUIDE_PATHS: readonly string[] = [...byPath.keys()];

export const GUIDE_PAGE_LENGTH = 32_000;
const PAGE_LENGTH = GUIDE_PAGE_LENGTH;
const MAX_FILE_BYTES = 512 * 1024;

export function listProductionGuides(): readonly Readonly<{
	topic: string;
	path: string;
}>[] {
	return guides;
}

export function isProductionGuidePath(path: string): boolean {
	return byPath.has(path);
}

/** The allowlist is checked before filesystem access, and even a symlink to an allowed document is refused. */
export function readProductionGuideBytes(
	path: string,
	root = PROGRAM_ROOT,
): Buffer {
	if (!isProductionGuidePath(path))
		throw new Error(`Unknown production guide path: ${path}`);
	let file = realpathSync(root);
	for (const part of path.split("/")) {
		file = join(file, part);
		if (lstatSync(file).isSymbolicLink())
			throw new Error(
				`Production guide must use a regular file without symlinks: ${path}`,
			);
	}
	const fd = openSync(
		file,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > MAX_FILE_BYTES)
			throw new Error(
				`Production guide must be a regular file at most ${MAX_FILE_BYTES} bytes: ${path}`,
			);
		return readFileSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Keep Markdown sections together when they fit and preserve the source bytes when pages are joined. */
export function paginateGuide(text: string, length = PAGE_LENGTH): string[] {
	const pages: string[] = [];
	let start = 0;
	while (text.length - start > length) {
		const limit = start + length;
		const boundary = [
			text.lastIndexOf("\n##", limit - 1),
			text.lastIndexOf("\n\n", limit - 1),
			text.lastIndexOf("\n", limit - 1),
		].find((i, preference) => i > start + (preference === 2 ? 0 : length / 2));
		// A character cutoff must not split a surrogate pair.
		const code = text.charCodeAt(limit);
		const split =
			boundary !== undefined
				? boundary + 1
				: limit - Number(code >= 0xdc00 && code <= 0xdfff);
		pages.push(text.slice(start, split));
		start = split;
	}
	pages.push(text.slice(start));
	return pages;
}

// PUBLIC_EXPORT.md excludes the approved originals under all frame/style refs, even in a maintainer checkout.
export function isPrivateProductionReference(path: string): boolean {
	return /^packages\/core\/templates\/guides\/(?:frames|styles)\/[^/]+\/refs\/[^/]+(?:\/|$)/.test(
		path,
	);
}

const PRIVATE_REFERENCE_REASON =
	"Private approved example excluded from the public Fishcut app. Use a user-provided approved script if available. Public fixture scripts are synthetic, not approved examples.";

type GuideLink = {
	path: string;
	fragment?: string;
	availability?: "private";
	reason?: string;
	alternative?: string;
};

function pageLinks(path: string, topic: string, content: string): GuideLink[] {
	const links = new Map<string, GuideLink>();
	const add = (linked: string | undefined, fragment?: string) => {
		if (!linked) return;
		if (isPrivateProductionReference(linked)) {
			links.set(linked, {
				path: linked,
				availability: "private",
				reason: PRIVATE_REFERENCE_REASON,
				alternative: GUIDES["sample-dev-demo"],
			});
		} else if (isProductionGuidePath(linked)) {
			links.set(`${linked}#${fragment ?? ""}`, {
				path: linked,
				...(fragment ? { fragment } : {}),
			});
		}
	};
	for (const match of content.matchAll(
		/\]\(([^)\s]+)\)|`([a-zA-Z0-9_./#-]+\.(?:md|json|txt)(?:#[^`\s]+)?)`/g,
	)) {
		const target = match[1] ?? match[2];
		if (!target || target.startsWith("/") || target.includes(":")) continue;
		const [relativePath, fragment] = target.split("#", 2);
		if (!relativePath) {
			add(path, fragment);
			continue;
		}
		if (
			isProductionGuidePath(relativePath) ||
			isPrivateProductionReference(relativePath)
		)
			add(relativePath, fragment);
		else {
			add(posix.join(posix.dirname(path), relativePath), fragment);
			if (
				relativePath.startsWith("references/") &&
				path.startsWith(`${REFERENCES}/`)
			)
				add(posix.join(SKILL, relativePath), fragment);
		}
	}
	if (path === GUIDES.workflow || path === GUIDES.script)
		add(GUIDES["frames-and-styles"]);
	if (path === GUIDES["frames-and-styles"] || path === GUIDES["script-outline"])
		add(GUIDES["sample-provenance"]);
	if (path === GUIDES["frames-and-styles"]) {
		for (const guide of guides)
			if (guide.path.startsWith(`${CATALOG}/`) && guide.path !== path)
				add(guide.path);
	} else if (topic.startsWith("frame-")) {
		const id = topic.slice("frame-".length);
		for (const guide of guides)
			if (guide.path.startsWith(`${CATALOG}/guides/frames/${id}/`))
				add(guide.path);
		const frame = FRAMES.find((entry) => entry.id === id);
		if (frame) add(byTopic.get(`style-${frame.default_style}`));
	} else if (topic.startsWith("style-")) {
		const id = topic.slice("style-".length);
		for (const guide of guides)
			if (guide.path.startsWith(`${CATALOG}/guides/styles/${id}/`))
				add(guide.path);
		add(byTopic.get(`sample-${id}`));
		const style = STYLES.find((entry) => entry.id === id);
		if (style) add(byTopic.get(`frame-${style.frame}`));
	}
	return [...links.values()];
}

/** The skill goes into Pi's system prompt whole, so its length must not depend on the guide reader's page size. */
export function readProductionSkill(root = PROGRAM_ROOT): {
	path: string;
	content: string;
} {
	return {
		path: GUIDES.skill,
		content: readProductionGuideBytes(GUIDES.skill, root).toString("utf8"),
	};
}

export function readProductionGuide(
	input: { topic?: string; path?: string; page?: number } = {},
	root = PROGRAM_ROOT,
) {
	const { topic, path: requestedPath, page = 1 } = input;
	if (topic !== undefined && requestedPath !== undefined)
		throw new Error("Choose one production guide topic or path");
	const path = requestedPath ?? byTopic.get(topic ?? "workflow");
	if (path === undefined)
		throw new Error(`Unknown production guide topic: ${topic}`);
	const selectedTopic = byPath.get(path);
	if (selectedTopic === undefined)
		throw new Error(
			isPrivateProductionReference(path)
				? PRIVATE_REFERENCE_REASON
				: `Unknown production guide path: ${path}`,
		);
	const source = readProductionGuideBytes(path, root).toString("utf8");
	const parts = paginateGuide(source);
	const content = parts[page - 1];
	if (!Number.isSafeInteger(page) || content === undefined)
		throw new Error(
			`Production guide page must be between 1 and ${parts.length}: ${path}`,
		);
	return {
		topic: selectedTopic,
		path,
		page,
		pages: parts.length,
		content,
		links: pageLinks(path, selectedTopic, content),
	};
}
