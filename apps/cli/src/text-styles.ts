// `text-styles` (glossary 내 프리셋, #1162) and `text-combos` (glossary 글자 조합). 내 프리셋 live in the daemon's data
// folder (`/api/text-styles`, apps/server/src/my-presets.ts), the same store the screen reads:
//   text-styles list                          the saved presets
//   text-styles save --label L --segment S    the look of a text segment of the project (or --params '{props}')
//   text-styles remove <id>
//   text-styles apply <id> --segment S        one text.apply_style with the stored props: one history entry
//   text-combos                               the repository's text combos; put one in with text.insert_combo
import type { VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

interface Preset {
	id: string;
	label: string;
	saved_at: string;
	props: { [key: string]: Json };
}

export interface TextStyleOptions {
	label?: string;
	segment?: string;
	params?: { [key: string]: unknown };
	actor?: string;
	group?: string;
	/** Opens the project (`--project`, default the current folder) and returns its API base. */
	project(): Promise<string>;
}

const line = (p: Preset) =>
	`${p.id.padEnd(16)} ${p.label}  (${Object.keys(p.props).join(", ")})`;

/** The text segment's look: its text asset's props without the words and the preset record. */
async function lookOf(
	client: DaemonClient,
	base: string,
	segmentId: string,
): Promise<{ [key: string]: Json }> {
	const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
	const segment = doc.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.id === segmentId);
	const asset = segment && doc.assets.find((a) => a.id === segment.asset_id);
	if (asset?.kind !== "text")
		throw failure("not_found", `no text segment "${segmentId}"`, {
			next: ["show", "--doc"],
		});
	const { text: _text, style_preset: _preset, ...look } = asset.props;
	return look as { [key: string]: Json };
}

export async function runTextStyles(
	args: readonly string[],
	o: TextStyleOptions,
	client: DaemonClient,
): Promise<Output> {
	const [sub, id] = args;
	if (sub === undefined || sub === "list") {
		const a = await client.requestOk("GET", "/api/text-styles");
		const presets = a.presets as Preset[];
		return {
			value: a,
			human: presets.length
				? presets.map(line).join("\n")
				: "no 내 프리셋 yet (text-styles save --label L --segment S)",
		};
	}
	if (sub === "save") {
		if (!o.label)
			throw failure("usage", "text-styles save needs --label", {
				next: ["text-styles", "--help"],
			});
		let props: { [key: string]: unknown };
		if (o.segment) props = await lookOf(client, await o.project(), o.segment);
		else if (o.params) props = o.params;
		else
			throw failure(
				"usage",
				"text-styles save needs --segment <text segment> or --params '{props}'",
				{ next: ["text-styles", "--help"] },
			);
		const a = await client.requestOk("POST", "/api/text-styles", {
			label: o.label,
			props: props as Json,
			...(id ? { id } : {}),
		});
		return { value: a, human: `saved ${line(a.preset as Preset)}` };
	}
	if (sub === "remove") {
		if (!id)
			throw failure("usage", "text-styles remove needs a preset id", {
				next: ["text-styles", "list"],
			});
		const a = await client.requestOk(
			"DELETE",
			`/api/text-styles/${encodeURIComponent(id)}`,
		);
		return { value: a, human: `removed ${id}` };
	}
	if (sub === "apply") {
		if (!id || !o.segment)
			throw failure(
				"usage",
				"text-styles apply needs a preset id and --segment <text segment>",
				{ next: ["text-styles", "list"] },
			);
		const presets = (await client.requestOk("GET", "/api/text-styles"))
			.presets as Preset[];
		const preset = presets.find((p) => p.id === id);
		if (!preset)
			throw failure("not_found", `no 내 프리셋 "${id}"`, {
				next: ["text-styles", "list"],
			});
		const base = await o.project();
		const a = await client.requestOk("POST", `${base}/apply`, {
			commands: [
				{
					type: "text.apply_style",
					params: {
						segment_id: o.segment,
						preset_id: preset.id,
						props: preset.props,
					},
				},
			],
			actor: o.actor ?? "ai",
			label: preset.label,
			...(o.group ? { group: o.group } : {}),
		});
		return {
			value: a,
			human: `applied ${preset.id} to ${o.segment} (revision ${String(a.revision)})`,
		};
	}
	throw failure("usage", `text-styles: unknown subcommand "${sub}"`, {
		next: ["--help"],
	});
}

export async function runTextCombos(client: DaemonClient): Promise<Output> {
	const a = await client.requestOk("GET", "/api/text-combos");
	const combos = a.combos as {
		id: string;
		label: string;
		duration_us: number;
		layers: { text: string }[];
	}[];
	return {
		value: a,
		human: combos
			.map(
				(c) =>
					`${c.id.padEnd(18)} ${c.label} (${(c.duration_us / 1e6).toFixed(1)}s): ${c.layers.map((l) => l.text).join(" / ")}`,
			)
			.join("\n"),
	};
}
