// Pinned comment templates (glossary 고정 댓글 템플릿, #1867). A pinned comment is the comment a person posts under a video
// and pins by hand: the services' APIs cannot pin a comment, so Fishcut never sends one. What Fishcut does is keep the words
// the person posts again and again, and show them in the review and after the upload.
//
// The pieces: a template is saved once (`PinnedTemplate`: a name and one text for each variant key), a channel says which
// variant it uses (`ChannelDefaults.pinnedVariant`) and may carry its own text for a template (`pinnedOverrides`), and a
// video names the template (`PublishCopy.pinnedTemplate`) or writes its own `pinnedComment`. `resolvePinned` is the one
// place that turns those into the words for one channel. Nothing here picks a variant by itself: not the only variant of a
// template, not the video's language (docs/decisions.md 2026-11-19: no rule from language to channel in code).
//
// Pure and free of Node, so the screen can import it (`@fishcut/core/publishing/pinned`).
import { truthy } from "../kernel/optional.ts";
import {
	type Channel,
	type PinnedTemplate,
	type PublishCopy,
	PublishError,
} from "./types.ts";

/** YouTube's comment limit; the largest text kept for a template, a channel's own text or a variant. */
export const PINNED_TEXT_MAX = 10_000;

/** A template name is typed on a command line and is a key of a channel's own texts: no spaces. */
export const TEMPLATE_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u;
/** A variant key is a short lowercase slug (`ko`, `en`, `en-gb`). It is free text, never read as a language code. */
export const VARIANT_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,15}$/;

const bad = (message: string) => new PublishError("bad_params", message);

/** The template name, or a `bad_params` error that says what a name is. */
export function templateName(value: unknown): string {
	if (typeof value !== "string" || !TEMPLATE_NAME_PATTERN.test(value))
		throw bad(
			"a pinned comment template name starts with a letter or digit and holds letters, digits, _, . or - (no spaces), up to 64 characters",
		);
	return value;
}

/** The variant key, or a `bad_params` error that says what a key is. */
export function variantKey(value: unknown): string {
	if (typeof value !== "string" || !VARIANT_KEY_PATTERN.test(value))
		throw bad(
			"a pinned comment variant key is lowercase letters, digits, _ or - and starts with a letter, up to 16 characters (for example ko or en)",
		);
	return value;
}

const hasControl = (text: string): boolean =>
	[...text].some((c) => {
		const n = c.codePointAt(0) ?? 0;
		return (n < 32 && n !== 9 && n !== 10 && n !== 13) || n === 127;
	});

/** A pinned comment text as saved: text that is not empty, trimmed, with no control character but tab and line breaks. */
export function pinnedText(value: unknown, what: string): string {
	if (typeof value !== "string" || value.trim() === "")
		throw bad(`${what} must be text that is not empty`);
	const text = value.trim();
	if ([...text].length > PINNED_TEXT_MAX)
		throw bad(`${what} is over ${PINNED_TEXT_MAX} characters`);
	if (hasControl(text)) throw bad(`${what} has a control character`);
	return text;
}

/** The `variants` of a template, an object of variant key to text with at least one key. */
export function parseVariants(value: unknown): Record<string, string> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw bad(
			'variants is an object of variant key to text, for example {"ko":"...","en":"..."}',
		);
	const entries = Object.entries(value);
	if (entries.length === 0) throw bad("variants needs at least one variant");
	const out: Record<string, string> = {};
	for (const [key, text] of entries)
		out[variantKey(key)] = pinnedText(text, `the "${key}" variant`);
	return out;
}

/** Where the words for a channel came from. */
export type PinnedSource =
	/** The video's own `pinnedComment`. */
	| "copy"
	/** The channel's own text for the template (`pinnedOverrides`). */
	| "channel"
	/** The variant of the named template that the channel uses. */
	| "variant"
	/** The video names no template and has no words of its own. */
	| "none"
	/** A template is named but its words for this channel cannot be found (`problems` says why). */
	| "unresolved";

export interface PinnedResolved {
	readonly source: PinnedSource;
	/** The words to post, or null when there are none (`none`) or they cannot be found (`unresolved`). */
	readonly text: string | null;
	/** The name of the pinned comment template that was named (also when the video's own words won). */
	readonly named?: string;
	/** The variant key that was read (`variant` only). */
	readonly variant?: string;
	/** What is wrong, in words: a missing template, a channel with no variant, a variant the template does not have. */
	readonly problems: readonly string[];
}

const own = (record: object | undefined, key: string): boolean =>
	record !== undefined && Object.hasOwn(record, key);

/**
 * The pinned comment for one channel. The video's own `pinnedComment` wins over a template. A named template needs to
 * exist; then the channel's own text for it wins over the variant the channel uses; a missing template, a channel with no
 * variant, or a template with no text for that variant is a problem, never a silent fallback to another variant.
 */
export function resolvePinned(input: {
	readonly copy: Pick<PublishCopy, "pinnedComment" | "pinnedTemplate">;
	readonly channel: Pick<Channel, "name" | "defaults">;
	readonly templates: readonly PinnedTemplate[];
}): PinnedResolved {
	const { copy, channel, templates } = input;
	const name = copy.pinnedTemplate || undefined;
	const written = copy.pinnedComment?.trim();
	if (written)
		return {
			source: "copy",
			text: written,
			...truthy({ named: name }),
			problems: [],
		};
	if (!name) return { source: "none", text: null, problems: [] };
	const unresolved = (problem: string, variant?: string): PinnedResolved => ({
		source: "unresolved",
		text: null,
		named: name,
		...truthy({ variant }),
		problems: [problem],
	});
	const template = templates.find((t) => t.name === name);
	if (!template)
		return unresolved(
			`the pinned comment template "${name}" does not exist (\`publish pinned list\` shows the saved ones)`,
		);
	const overrides = channel.defaults?.pinnedOverrides;
	const channelText = own(overrides, name) ? overrides?.[name]?.trim() : "";
	if (channelText)
		return { source: "channel", text: channelText, named: name, problems: [] };
	const variant = channel.defaults?.pinnedVariant;
	if (!variant)
		return unresolved(
			`the channel "${channel.name}" has no pinned comment variant, so the template "${name}" has no words for it; choose one with \`publish defaults <channel> --params '{"pinned_variant":"<variant>"}'\` (it is not guessed from the language)`,
		);
	const text = own(template.variants, variant)
		? template.variants[variant]?.trim()
		: "";
	if (!text)
		return unresolved(
			`the pinned comment template "${name}" has no "${variant}" variant (the channel "${channel.name}" uses "${variant}"; the template has ${Object.keys(template.variants).join(", ") || "none"}); add it with \`publish pinned set ${name}\` or give the channel its own text`,
			variant,
		);
	return { source: "variant", text, named: name, variant, problems: [] };
}

/** The review's lines for the pinned comment: one header line and the words, one line each, indented. */
export function pinnedLines(r: PinnedResolved): string[] {
	const how =
		"not sent: the services cannot pin a comment through their APIs, so post it and pin it by hand after the upload";
	if (r.source === "none") return ["pinned comment: none"];
	if (r.text === null || r.source === "unresolved")
		return [
			`pinned comment: the template "${r.named ?? ""}" has no words for this channel (see problems)`,
		];
	const from =
		r.source === "copy"
			? `written for this video${r.named ? `; the template "${r.named}" is not used` : ""}`
			: r.source === "channel"
				? `template "${r.named}", this channel's own text`
				: `template "${r.named}", variant "${r.variant}"`;
	return [
		`pinned comment (${from}; ${how}):`,
		...r.text.split(/\r?\n/).map((line) => `  ${line}`),
	];
}
