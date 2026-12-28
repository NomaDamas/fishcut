// The one execution point. A command or a batch runs against an immutable document; the result is checked
// with validateDocument and any error (a handler precondition or the checked result) rejects the whole batch.
import {
	type Asset,
	assetIdsOf,
	innerOnlyAssets,
	type KindLookup,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { canonicalJson } from "../kernel/index.ts";
import type { CommandRegistry } from "./command.ts";
import { diffDocuments } from "./diff.ts";
import { Params } from "./params.ts";
import {
	type Actor,
	type ApplyResult,
	type Command,
	type CommandError,
	CommandFailure,
	type CommandInput,
} from "./types.ts";

export interface ApplyOptions {
	readonly actor?: Actor;
	/** Skip validateDocument on the result. Only for trusted internal callers and benchmarks. */
	readonly skipValidation?: boolean;
}

function toList(input: CommandInput): readonly Command[] {
	return Array.isArray(input) ? input : [input as Command];
}

export class CommandRunner {
	constructor(
		readonly kinds: KindLookup,
		readonly registry: CommandRegistry,
	) {}

	apply(
		doc: VideoDocument,
		input: CommandInput,
		options: ApplyOptions = {},
	): ApplyResult {
		const ctx = { kinds: this.kinds, actor: options.actor ?? "human" };
		const commands = toList(input);
		const reject = (errors: CommandError[]): ApplyResult => ({
			ok: false,
			doc,
			changes: {},
			changed_ids: [],
			errors,
		});
		if (commands.length === 0)
			return reject([
				{
					index: -1,
					type: "",
					path: "",
					code: "bad_params",
					message: "a batch needs at least one command",
				},
			]);

		let next = doc;
		for (const [index, command] of commands.entries()) {
			const type =
				typeof command === "object" && command !== null
					? String(command.type)
					: "";
			const handler = this.registry.get(type);
			if (!handler)
				return reject([
					{
						index,
						type,
						path: "type",
						code: "unknown_command",
						message: `command "${type}" is not registered`,
					},
				]);
			try {
				const previous = next;
				next = handler.run(previous, new Params(command.params), ctx);
				if (ctx.actor !== "system") {
					const locked = editedLockedTrack(
						previous,
						next,
						type !== "asset.refresh_props",
					);
					if (locked)
						return reject([
							{
								index,
								type,
								path: "params",
								code: "conflict",
								message: `track "${locked}" is locked; unlock it before editing its segments`,
							},
						]);
				}
			} catch (error) {
				if (!(error instanceof CommandFailure)) throw error;
				return reject([
					{
						index,
						type,
						path: error.path,
						code: error.code,
						message: error.message,
					},
				]);
			}
		}

		// rules the document keeps after every batch (#1012): same apply, same history entry
		const beforeRules = next;
		for (const rule of this.registry.rules()) next = rule(next, ctx);
		if (ctx.actor !== "system" && beforeRules !== next) {
			const locked = editedLockedTrack(beforeRules, next);
			if (locked)
				return reject([
					{
						index: -1,
						type: "",
						path: "tracks",
						code: "conflict",
						message: `a document rule would edit locked track "${locked}"`,
					},
				]);
		}

		const nested = innerTimelineEdits(doc, next);
		if (nested.length > 0) return reject(nested);

		if (!options.skipValidation) {
			const errors = validateDocument(next, this.kinds, doc);
			if (errors.length > 0)
				return reject(errors.map((e) => ({ index: -1, type: "", ...e })));
		}
		const changes = diffDocuments(doc, next);
		return {
			ok: true,
			doc: next,
			changes,
			changed_ids: Object.keys(changes),
			errors: [],
		};
	}

	/** Same result as apply, named for callers that only want to see what would happen. Nothing is stored. */
	dryRun(
		doc: VideoDocument,
		input: CommandInput,
		options: ApplyOptions = {},
	): ApplyResult {
		return this.apply(doc, input, options);
	}
}

const same = (a: unknown, b: unknown) =>
	a === b || canonicalJson(a) === canonicalJson(b);

/** Check each batch step against the locks in effect at that step. Track controls can still unlock it.
 * Rebuilding titles and other edits can change an asset without changing the segment that references it.
 */
function editedLockedTrack(
	before: VideoDocument,
	after: VideoDocument,
	checkAssets = true,
): string | undefined {
	const assetsChanged = checkAssets && before.assets !== after.assets;
	if (before.tracks === after.tracks && !assetsChanged) return undefined;
	const locked = before.tracks.filter((t) => t.locked);
	if (!locked.length) return undefined;
	const assets = assetsChanged
		? new Map(after.assets.map((a) => [a.id, a]))
		: undefined;
	const changedAssets =
		assets &&
		new Set(
			before.assets.filter((a) => !same(a, assets.get(a.id))).map((a) => a.id),
		);
	for (const track of locked) {
		const next = after.tracks.find((t) => t.id === track.id);
		if (!next || !same(track.segments, next.segments)) return track.id;
		if (assets && changedAssets?.size) {
			const used = assetIdsOf([track]);
			// Set iteration visits added ids once, even for shared or cyclic compound timelines.
			for (const id of used) {
				if (changedAssets.has(id)) return track.id;
				const timeline = assets.get(id)?.timeline;
				if (timeline)
					for (const inner of assetIdsOf(timeline.tracks)) used.add(inner);
			}
		}
	}
	return undefined;
}

/**
 * A 복합 조각's inner timeline is read only (#1368): no command changes it, nor an asset only inner timelines use. The
 * CapCut writer keeps the inner draft as it is, so such a change would be lost on write; it is refused here instead.
 * A compound asset that goes away (its last outer 조각 deleted) may take its inner assets with it.
 */
function innerTimelineEdits(
	before: VideoDocument,
	after: VideoDocument,
): CommandError[] {
	if (before.assets === after.assets) return [];
	const was = new Map(before.assets.map((a) => [a.id, a]));
	const now = new Map(after.assets.map((a, i) => [a.id, { a, i }]));
	const errors: CommandError[] = [];
	const refuse = (i: number, message: string) =>
		errors.push({
			index: -1,
			type: "",
			path: `assets[${i}]`,
			code: "conflict",
			message,
		});
	for (const [id, { a, i }] of now) {
		const old = was.get(id);
		if (old?.timeline && !same(old.timeline, a.timeline))
			refuse(
				i,
				`the inner timeline of the 복합 조각 asset "${id}" is read only`,
			);
	}
	for (const [id, compound] of innerOnlyAssets(before)) {
		const kept = now.get(id);
		const owner: Asset | undefined = now.get(compound.id)?.a;
		if (!owner) continue;
		if (!kept)
			refuse(
				now.get(compound.id)?.i ?? -1,
				`asset "${id}" is used inside the 복합 조각 asset "${compound.id}" and cannot be removed`,
			);
		else if (!same(was.get(id), kept.a))
			refuse(
				kept.i,
				`asset "${id}" is used only inside the 복합 조각 asset "${compound.id}", whose inner timeline is read only`,
			);
	}
	return errors;
}
