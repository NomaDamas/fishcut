// The patch `publish defaults` applies to a channel's settings (glossary 채널 기본값, `Channel.defaults`, #1867). Pure: it
// reads the stored settings and a person's patch and returns the new settings, or throws `bad_params` and changes nothing.
//
// A patch is merge-style: a field left out stays, a field set to `null` (or an empty text) is cleared, and a field the patch
// does not know is refused. Settings already stored that this version does not know are carried over untouched. The names
// are the daemon's snake_case (the params of a job and the routes use the same style); the stored names are camelCase.
import { pinnedText, templateName, variantKey } from "./pinned.ts";
import {
	type ChannelDefaults,
	type PinnedTemplate,
	PRIVACY,
	PublishError,
} from "./types.ts";

export const DEFAULTS_FIELDS = [
	"description",
	"tags",
	"category_id",
	"privacy_status",
	"pinned_variant",
	"pinned_overrides",
	"voice_preset",
] as const;

/** YouTube's description limit in characters (a longer one is refused by `problems` in any case). */
const DESCRIPTION_MAX = 5000;
const TAG_MAX_CHARS = 100;
const TAGS_MAX = 50;

const bad = (message: string) => new PublishError("bad_params", message);

const has = (patch: object, key: (typeof DEFAULTS_FIELDS)[number]): boolean =>
	Object.hasOwn(patch, key);

/**
 * The settings after the patch. `undefined` means the channel has no settings left (the stored `defaults` is then removed).
 * `templates` are the saved pinned comment templates: a channel's own text can only be for a template that exists.
 * `voicePresets` are the ids of the voice presets this computer has, for the same reason.
 */
export function applyDefaultsPatch(
	current: ChannelDefaults | undefined,
	patch: unknown,
	templates: readonly PinnedTemplate[],
	voicePresets: readonly string[] = [],
): ChannelDefaults | undefined {
	if (typeof patch !== "object" || patch === null || Array.isArray(patch))
		throw bad(
			`the settings are an object with some of ${DEFAULTS_FIELDS.join(", ")}`,
		);
	const keys = Object.keys(patch);
	for (const key of keys)
		if (!(DEFAULTS_FIELDS as readonly string[]).includes(key))
			throw bad(
				`unknown setting "${key}" (${DEFAULTS_FIELDS.join(", ")}); settings not listed here are not changed by this command`,
			);
	if (keys.length === 0)
		throw bad(`nothing to change: give some of ${DEFAULTS_FIELDS.join(", ")}`);
	const p = patch as Record<string, unknown>;
	const next: { -readonly [K in keyof ChannelDefaults]: ChannelDefaults[K] } & {
		[key: string]: unknown;
	} = { ...current };

	if (has(p, "description")) {
		const v = p.description;
		if (v === null || v === "") delete next.description;
		else if (typeof v !== "string" || v.trim() === "")
			throw bad("description is text, or null to clear it");
		else if ([...v].length > DESCRIPTION_MAX)
			throw bad(`description is over ${DESCRIPTION_MAX} characters`);
		else next.description = v;
	}
	if (has(p, "tags")) {
		const v = p.tags;
		if (v === null) delete next.tags;
		else if (!Array.isArray(v) || v.some((t) => typeof t !== "string"))
			throw bad("tags is a list of text, or null to clear it");
		else {
			const tags = v.map((t) => (t as string).trim());
			if (tags.some((t) => t === "" || [...t].length > TAG_MAX_CHARS))
				throw bad(
					`each tag is text of 1 to ${TAG_MAX_CHARS} characters after trimming`,
				);
			if (tags.length > TAGS_MAX)
				throw bad(`there are more than ${TAGS_MAX} tags`);
			if (tags.length === 0) delete next.tags;
			else next.tags = tags;
		}
	}
	if (has(p, "category_id")) {
		const v = p.category_id;
		if (v === null || v === "") delete next.categoryId;
		else if (typeof v !== "string" || !/^\d{1,3}$/.test(v))
			throw bad(
				"category_id is YouTube's category number as text (for example 22), or null to clear it",
			);
		else next.categoryId = v;
	}
	if (has(p, "privacy_status")) {
		const v = p.privacy_status;
		if (v === null) delete next.privacyStatus;
		else if (typeof v !== "string" || !PRIVACY.includes(v as never))
			throw bad(
				`privacy_status is one of ${PRIVACY.join(", ")}, or null to clear it`,
			);
		else next.privacyStatus = v as (typeof PRIVACY)[number];
	}
	if (has(p, "pinned_variant")) {
		const v = p.pinned_variant;
		if (v === null || v === "") delete next.pinnedVariant;
		else next.pinnedVariant = variantKey(v);
	}
	if (has(p, "pinned_overrides")) {
		const v = p.pinned_overrides;
		if (v === null) delete next.pinnedOverrides;
		else if (typeof v !== "object" || Array.isArray(v))
			throw bad(
				'pinned_overrides is an object of template name to this channel\'s own text (null removes one, for example {"demo":"..."}), or null to clear them all',
			);
		else {
			const merged: Record<string, string> = { ...next.pinnedOverrides };
			for (const [name, text] of Object.entries(v)) {
				templateName(name);
				if (text === null) {
					delete merged[name];
					continue;
				}
				if (!templates.some((t) => t.name === name))
					throw bad(
						`there is no pinned comment template "${name}" (\`publish pinned list\`): a channel's own text is for a template that exists`,
					);
				merged[name] = pinnedText(text, `the own text for "${name}"`);
			}
			if (Object.keys(merged).length === 0) delete next.pinnedOverrides;
			else next.pinnedOverrides = merged;
		}
	}
	if (has(p, "voice_preset")) {
		const v = p.voice_preset;
		if (v === null || v === "") delete next.voicePreset;
		else if (typeof v !== "string" || !voicePresets.includes(v))
			throw bad(
				`voice_preset is the id of a voice preset of this computer (${voicePresets.join(", ")}), or null to clear it`,
			);
		else next.voicePreset = v;
	}
	return Object.keys(next).length > 0 ? next : undefined;
}
