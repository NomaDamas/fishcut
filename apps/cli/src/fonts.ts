// `fonts` (glossary 온라인 글꼴): the same online fonts the 글자 inspector lists, and the same import it sends.
//   fonts [list]                               the catalogue: id, provider, weights, name (family)
//   fonts import <id> [--weight N] [--segment S]
//                                              put the font in the project's fonts/ (the daemon downloads it from the
//                                              catalogue's URL once); with --segment, one text.set_style naming that
//                                              family and the served weight (one history entry)
import {
	FONT_PROVIDER_NAMES,
	FONT_SOURCES,
	fontSource,
	nearestWeight,
} from "@fishcut/core/library/font-sources";
import { type DaemonClient, failure } from "./client.ts";
import type { Output } from "./review.ts";

export interface FontOptions {
	weight?: string;
	segment?: string;
	actor?: string;
	group?: string;
	/** Opens the project (`--project`, default the current folder) and returns its API base. */
	project(): Promise<string>;
}

export async function runFonts(
	args: readonly string[],
	o: FontOptions,
	client: DaemonClient,
): Promise<Output> {
	const [sub, id] = args;
	if (sub === undefined || sub === "list") {
		const fonts = FONT_SOURCES.map((s) => ({
			id: s.id,
			name: s.name,
			family: s.family,
			provider: s.provider,
			weights: s.weights,
			page: s.page,
			condition: s.condition,
		}));
		return {
			value: { ok: true, fonts },
			human: fonts
				.map(
					(s) =>
						`${s.id.padEnd(34)} ${FONT_PROVIDER_NAMES[s.provider].padEnd(12)} ${s.weights.join(",").padEnd(12)} ${s.name}${s.name === s.family ? "" : ` (${s.family})`}`,
				)
				.join("\n"),
		};
	}
	if (sub !== "import" || !id)
		throw failure("usage", "fonts [list] | fonts import <id> [--weight N]", {
			next: ["fonts", "--help"],
		});
	const source = fontSource(id);
	if (!source)
		throw failure("not_found", `no online font "${id}"`, { next: ["fonts"] });
	const wanted = o.weight === undefined ? 400 : Number(o.weight);
	if (!Number.isFinite(wanted))
		throw failure("usage", "--weight is a number such as 400 or 700");
	const weight = nearestWeight(source, wanted);
	const base = await o.project();
	const a = await client.requestOk("POST", `${base}/fonts/import`, {
		source_id: source.id,
		weight,
	});
	const font = a.font as {
		family: string;
		weight: number;
		downloaded: boolean;
	};
	let applied: { [key: string]: unknown } | undefined;
	if (o.segment)
		applied = await client.requestOk("POST", `${base}/apply`, {
			commands: [
				{
					type: "text.set_style",
					params: {
						segment_id: o.segment,
						props: { font_family: font.family, font_weight: font.weight },
					},
				},
			],
			label: "글꼴 바꾸기",
			actor: o.actor ?? "ai",
			...(o.group ? { group: o.group } : {}),
		});
	return {
		value: { ...a, ...(applied ? { applied } : {}) },
		human: `${font.family} ${font.weight} ${font.downloaded ? "downloaded into" : "already in"} the project's fonts/${weight === wanted ? "" : ` (nearest served weight to ${wanted})`}${o.segment ? `; ${o.segment} uses it` : ""}`,
	};
}
