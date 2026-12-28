// Which models a picker offers (#2894). Pi lists every model a service still answers for: retired generations, dated
// copies, and models for one trade such as healthcare. The rule only leaves models out, and the newest of each line
// always stays, so a model that comes out tomorrow is offered without a change here. A model left out can still be
// called by its ID.
import rules from "./current-models.json" with { type: "json" };

/** Services whose names the rule was checked against. Another one keeps its whole list. */
const PROVIDERS: ReadonlySet<string> = new Set(rules.providers);
/** Words in an ID that say the model is for one trade or one tool, not for a conversation. */
const SPECIAL: ReadonlySet<string> = new Set(rules.special);
/** Lines their company replaced with lines of other names, and the last version of each. A newer one is offered again. */
const ENDED: ReadonlyMap<string, readonly number[]> = new Map(
	Object.entries(rules.ended).map(([line, last]) => [
		line,
		last.split(".").map(Number),
	]),
);

interface ListedModel {
	readonly provider: string;
	readonly id: string;
}

interface Name {
	/** The ID without its version: `claude-opus`, `gpt-astra`. */
	readonly line: string;
	readonly version: readonly number[];
}

const DATED = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

/** `claude-opus-5-6` and `claude-opus-5.6` are both line `claude-opus`, version 5.6. Undefined without a version. */
function nameOf(id: string): Name | undefined {
	const words = id.split("-").filter((word) => word !== "preview");
	// o3 and gpt-4o carry a letter on their number; 26b and 256k are sizes
	const at = words.findIndex((word) => /^o?\d+(?:\.\d+)*o?$/.test(word));
	const first = words[at];
	if (first === undefined) return undefined;
	const minor = words[at + 1];
	const split = !first.includes(".") && /^\d{1,2}$/.test(minor ?? "");
	return {
		line: [
			...words.slice(0, at),
			...(first.startsWith("o") ? ["o"] : []),
			...words.slice(at + (split ? 2 : 1)),
		].join("-"),
		version: `${first.replaceAll("o", "")}${split ? `.${minor}` : ""}`
			.split(".")
			.map(Number),
	};
}

type Versioned = Pick<Name, "version">;
function newestFirst(a: Versioned, b: Versioned): number {
	const length = Math.max(a.version.length, b.version.length);
	for (let i = 0; i < length; i++) {
		const difference = (b.version[i] ?? 0) - (a.version[i] ?? 0);
		if (difference) return difference;
	}
	return 0;
}

function ended(name: Name): boolean {
	const version = ENDED.get(name.line);
	return version !== undefined && newestFirst(name, { version }) >= 0;
}

/** The newest version of a line, and the one before it while both are of one generation (5.6 and 5.5, not 5.5 and 4.5). */
function currentVersions(names: readonly Name[]): ReadonlySet<string> {
	const versions = new Map(
		[...names].sort(newestFirst).map((n) => [n.version.join("."), n.version]),
	);
	const [newest, before] = [...versions];
	return new Set(
		[newest, before?.[1][0] === newest?.[1][0] ? before : undefined].flatMap(
			(version) => (version ? [version[0]] : []),
		),
	);
}

function groupedBy<T>(items: readonly T[], key: (item: T) => string): T[][] {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const group = groups.get(key(item));
		if (group) group.push(item);
		else groups.set(key(item), [item]);
	}
	return [...groups.values()];
}

/** What is left of one service's list: line by line, each with its newest version first. */
function offered<M extends ListedModel>(
	models: readonly M[],
	keep: (model: M) => boolean,
): M[] {
	const ids = new Set(models.map((m) => m.id));
	const leftOut = (id: string, name: Name | undefined) =>
		id.split("-").some((word) => SPECIAL.has(word)) ||
		id.endsWith("-latest") ||
		(DATED.test(id) && ids.has(id.replace(DATED, ""))) ||
		(name !== undefined && ended(name));
	const named = models.map((model) => ({ model, name: nameOf(model.id) }));
	return groupedBy(named, (m) => m.name?.line ?? m.model.id).flatMap((line) => {
		const candidates = line.filter((m) => !leftOut(m.model.id, m.name));
		const current = currentVersions(
			candidates.flatMap(({ name }) => (name ? [name] : [])),
		);
		return line
			.filter(
				(m) =>
					keep(m.model) ||
					(candidates.includes(m) &&
						(!m.name || current.has(m.name.version.join(".")))),
			)
			.sort((a, b) => (a.name && b.name ? newestFirst(a.name, b.name) : 0))
			.map(({ model }) => model);
	});
}

/**
 * The models to offer, service by service. `keep` answers for a model that stays whatever its name says: the one the
 * person chose, or one they added themselves.
 */
export function currentModels<M extends ListedModel>(
	models: readonly M[],
	keep: (model: M) => boolean = () => false,
): M[] {
	return groupedBy(models, (m) => m.provider).flatMap((list) =>
		PROVIDERS.has(list[0]?.provider ?? "") ? offered(list, keep) : list,
	);
}
