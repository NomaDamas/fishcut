// One undo history for everyone (people in the UI, the AI through the CLI, the system). Entries are
// snapshot pairs of immutable documents: commands copy only the nodes they change, so a snapshot costs about
// the changed path and undo is "point at the earlier snapshot". Memory only; nothing here touches the disk.

import {
	type Actor,
	type ApplyResult,
	type Changes,
	type Command,
	type CommandInput,
	type CommandRunner,
	diffDocuments,
	fillPlaceholder,
	type SegmentProposal,
} from "../commands/index.ts";
import type { Asset, VideoDocument } from "../document/index.ts";
import { validateDocument } from "../document/index.ts";

export interface EntryMeta {
	readonly actor: Actor;
	/** Human-readable, e.g. "Move clip" or "AI: build intro". */
	readonly label: string;
	/** Entries sharing a group id undo and redo together (one AI turn = one group). */
	readonly group?: string;
}

export interface HistoryEntry extends EntryMeta {
	readonly id: string;
	/** Command types that made the entry, in order. */
	readonly commands: readonly string[];
	readonly before: VideoDocument;
	readonly after: VideoDocument;
	readonly changes: Changes;
}

/** `reset`: the history starts over from a document read again (a draft project re-imported from its draft). */
export type CommitReason =
	| "commit"
	| "amend"
	| "undo"
	| "redo"
	| "write_back"
	| "reset";

/** Emitted whenever the committed document changes. The daemon saves on this; history does no I/O. */
export interface CommittedEvent {
	readonly reason: CommitReason;
	readonly doc: VideoDocument;
	readonly changes: Changes;
	readonly changed_ids: readonly string[];
	readonly entry?: HistoryEntry;
}

/** Emitted for uncommitted changes (gesture updates, edits inside a transaction, cancel, rollback). */
export interface UpdatedEvent {
	readonly doc: VideoDocument;
	readonly changes: Changes;
	readonly changed_ids: readonly string[];
}

export interface HistoryOptions {
	/** Keep at most this many undo entries; older ones are dropped. Off (unlimited) by default. */
	readonly maxEntries?: number;
}

export interface ApplyMeta extends EntryMeta {
	/** Merge into the previous entry instead of adding one (e.g. a second nudge of the same slider). */
	readonly amend?: boolean;
	/** Return the would-be result; the document and the history stay as they are. */
	readonly dryRun?: boolean;
}

export type HistoryResult = ApplyResult & { readonly entry?: HistoryEntry };

export interface WriteBackResult {
	/** Distinct snapshots (current document included) that now hold the finished asset. */
	readonly updated: number;
	/** Snapshots that had the placeholder but would not validate with the result; they keep the placeholder. */
	readonly skipped: number;
}

export class HistoryError extends Error {}

/**
 * Asked before the committed document changes (an entry, an amendment, a gesture's or a transaction's commit, undo,
 * redo) with the document it would become. Throwing refuses the change: the history stays as it was (a gesture and a
 * transaction go back to where they began) and the error reaches the caller. The daemon writes a draft project's
 * CapCut draft here (#1376), so a refused write leaves no entry.
 */
export type CommitGuard = (next: VideoDocument, reason: CommitReason) => void;

interface Gesture {
	readonly meta: EntryMeta;
	readonly base: VideoDocument;
	commands: string[];
}

interface TxFrame {
	/** Only the transact call that opened this frame may end it. Manual nested frames have no owner. */
	readonly owner?: symbol;
	readonly meta: EntryMeta;
	readonly base: VideoDocument;
	readonly commands: string[];
}

interface Mark {
	readonly undo: readonly HistoryEntry[];
	readonly redo: readonly HistoryEntry[];
	readonly doc: VideoDocument;
}

/** `make`, asked once for each key (a document, or a place in a saved list); the answer is kept. */
export function remembered<K, V>(make: (key: K) => V): (key: K) => V {
	const made = new Map<K, V>();
	return (key) => {
		const known = made.get(key);
		if (known !== undefined) return known;
		const value = make(key);
		made.set(key, value);
		return value;
	};
}

function change(before: VideoDocument, after: VideoDocument): UpdatedEvent {
	const changes = diffDocuments(before, after);
	return { doc: after, changes, changed_ids: Object.keys(changes) };
}

function commandTypes(input: CommandInput): string[] {
	const list = Array.isArray(input) ? input : [input as Command];
	return list.map((c) => c.type);
}

export class History {
	readonly #runner: CommandRunner;
	readonly #maxEntries: number;
	#doc: VideoDocument;
	#undo: HistoryEntry[] = [];
	#redo: HistoryEntry[] = [];
	#gesture: Gesture | undefined;
	readonly #tx: TxFrame[] = [];
	readonly #marks = new Map<string, Mark>();
	#seq = 0;
	readonly #committed = new Set<(e: CommittedEvent) => void>();
	#guard: CommitGuard | undefined;
	readonly #updated = new Set<(e: UpdatedEvent) => void>();

	constructor(
		runner: CommandRunner,
		doc: VideoDocument,
		options: HistoryOptions = {},
	) {
		this.#runner = runner;
		this.#doc = doc;
		const max = options.maxEntries ?? 0;
		if (!Number.isInteger(max) || max < 0)
			throw new HistoryError("maxEntries must be a non-negative integer");
		this.#maxEntries = max;
	}

	// ---------- reading ----------

	get doc(): VideoDocument {
		return this.#doc;
	}
	/** The document without what an open gesture or transaction changed: what was committed (an autosave writes it). */
	get committedDoc(): VideoDocument {
		return this.#tx[0]?.base ?? this.#gesture?.base ?? this.#doc;
	}
	get canUndo(): boolean {
		return this.#undo.length > 0 && !this.busy;
	}
	get canRedo(): boolean {
		return this.#redo.length > 0 && !this.busy;
	}
	get inGesture(): boolean {
		return this.#gesture !== undefined;
	}
	get inTransaction(): boolean {
		return this.#tx.length > 0;
	}
	get busy(): boolean {
		return this.inGesture || this.inTransaction;
	}
	/** Undo entries, oldest first. */
	get entries(): readonly HistoryEntry[] {
		return this.#undo;
	}
	/** Redo entries, next to redo last. */
	get redoEntries(): readonly HistoryEntry[] {
		return this.#redo;
	}

	on(event: "committed", listener: (e: CommittedEvent) => void): () => void;
	on(event: "updated", listener: (e: UpdatedEvent) => void): () => void;
	on(
		event: "committed" | "updated",
		listener: ((e: CommittedEvent) => void) | ((e: UpdatedEvent) => void),
	): () => void {
		const set = (
			event === "committed" ? this.#committed : this.#updated
		) as Set<typeof listener>;
		set.add(listener);
		return () => set.delete(listener);
	}

	/** Sets (or with undefined removes) the commit guard. */
	setCommitGuard(guard: CommitGuard | undefined): void {
		this.#guard = guard;
	}

	/**
	 * Puts saved entries back (a daemon restart, #1376): `undo` oldest first, `redo` next to redo last, made from one
	 * set of snapshots. The current document becomes the newest undo entry's `after` (or, without one, the next redo
	 * entry's `before`); the caller checks that it is the document it has.
	 */
	restore(undo: readonly HistoryEntry[], redo: readonly HistoryEntry[]): void {
		this.#requireIdle();
		this.#undo = [...undo];
		this.#redo = [...redo];
		this.#marks.clear();
		this.#doc = undo.at(-1)?.after ?? redo.at(-1)?.before ?? this.#doc;
		const ids = [...undo, ...redo]
			.map((e) => /^h_(\d+)$/.exec(e.id)?.[1])
			.filter((x): x is string => x !== undefined)
			.map(Number);
		this.#seq = Math.max(this.#seq, ...ids, 0);
	}

	#requireIdle(when = "first"): void {
		if (this.busy)
			throw new HistoryError(`close the gesture or transaction ${when}`);
	}

	#openGesture(): Gesture {
		if (!this.#gesture) throw new HistoryError("no gesture is open");
		return this.#gesture;
	}

	/** Makes `doc` the current document, not committed. */
	#show(doc: VideoDocument): void {
		const previous = this.#doc;
		this.#doc = doc;
		this.#emitUpdated(previous, doc);
	}

	/** Makes `doc` the committed document without a new entry. */
	#moveTo(doc: VideoDocument, reason: CommitReason): void {
		const previous = this.#doc;
		this.#doc = doc;
		this.#emitCommitted(reason, previous, doc);
	}

	// ---------- plain edits ----------

	/** Run a command or an atomic batch and record it as one entry (or into the open transaction). */
	apply(input: CommandInput, meta: ApplyMeta): HistoryResult {
		if (this.#gesture)
			throw new HistoryError(
				"a gesture is open: use update(), then commit() or cancel()",
			);
		const result = this.#runner.apply(this.#doc, input, { actor: meta.actor });
		if (!result.ok || meta.dryRun || result.doc === this.#doc) return result;
		if (this.#tx.length === 0)
			this.#guard?.(result.doc, meta.amend === true ? "amend" : "commit");
		const before = this.#doc;
		this.#doc = result.doc;
		const entry = this.#record(
			before,
			result.doc,
			meta,
			commandTypes(input),
			meta.amend === true,
		);
		return entry ? { ...result, entry } : result;
	}

	// ---------- gestures: a drag is one entry ----------

	/** Start a gesture. Updates replace each other (each runs against the document at begin). */
	begin(meta: EntryMeta): void {
		if (this.#gesture) throw new HistoryError("a gesture is already open");
		this.#gesture = { meta, base: this.#doc, commands: [] };
	}

	/** Show the gesture's current state. A rejected update keeps the last good state. */
	update(input: CommandInput): ApplyResult {
		const g = this.#openGesture();
		const result = this.#runner.apply(g.base, input, { actor: g.meta.actor });
		if (!result.ok) return result;
		g.commands = commandTypes(input);
		this.#show(result.doc);
		return result;
	}

	/** End the gesture as one entry (none when nothing changed). */
	commit(): HistoryEntry | undefined {
		const g = this.#openGesture();
		try {
			if (this.#doc !== g.base && !this.inTransaction)
				this.#guard?.(this.#doc, "commit");
		} catch (error) {
			this.cancel();
			throw error;
		}
		this.#gesture = undefined;
		if (this.#doc === g.base) return undefined;
		return this.#record(g.base, this.#doc, g.meta, g.commands, false);
	}

	/** Drop the gesture and go back to the document at begin (bail). */
	cancel(): void {
		const g = this.#openGesture();
		this.#gesture = undefined;
		this.#show(g.base);
	}

	// ---------- transactions: many edits, one entry, nestable ----------

	beginTransaction(meta: EntryMeta): void {
		this.#beginTransaction(meta);
	}

	#beginTransaction(meta: EntryMeta, owner?: symbol): void {
		if (this.#gesture)
			throw new HistoryError("finish the gesture before a transaction");
		this.#tx.push({ meta, base: this.#doc, commands: [], owner });
	}

	#popTransaction(owner?: symbol): TxFrame {
		const frame = this.#tx.at(-1);
		if (!frame) throw new HistoryError("no transaction is open");
		if (owner !== frame.owner)
			throw new HistoryError(
				"transact owns this transaction and closes it when its callback returns",
			);
		this.#tx.pop();
		return frame;
	}

	/** Close the innermost transaction. The outermost one records one entry with the outer meta. */
	commitTransaction(): HistoryEntry | undefined {
		return this.#commitTransaction();
	}

	#commitTransaction(owner?: symbol): HistoryEntry | undefined {
		if (this.#gesture)
			throw new HistoryError(
				"finish the gesture before committing the transaction",
			);
		const frame = this.#popTransaction(owner);
		const outer = this.#tx.at(-1);
		if (outer) {
			outer.commands.push(...frame.commands);
			return undefined;
		}
		if (this.#doc === frame.base) return undefined;
		try {
			this.#guard?.(this.#doc, "commit");
		} catch (error) {
			this.#show(frame.base);
			throw error;
		}
		return this.#record(
			frame.base,
			this.#doc,
			frame.meta,
			frame.commands,
			false,
		);
	}

	/** Undo everything since the innermost beginTransaction; outer transactions keep their earlier edits. */
	rollbackTransaction(): void {
		this.#rollbackTransaction();
	}

	#rollbackTransaction(owner?: symbol): void {
		const frame = this.#popTransaction(owner);
		this.#gesture = undefined;
		this.#show(frame.base);
	}

	/** Run fn inside a transaction: commit when it returns, roll back and rethrow when it throws. */
	transact<T>(meta: EntryMeta, fn: (history: this) => T): T {
		const depth = this.#tx.length;
		const owner = Symbol("transact");
		this.#beginTransaction(meta, owner);
		try {
			const value = fn(this);
			if (this.#tx.length !== depth + 1)
				throw new HistoryError("finish nested transactions before returning");
			this.#commitTransaction(owner);
			return value;
		} catch (error) {
			while (this.#tx.length > depth + 1) this.rollbackTransaction();
			if (this.#tx.length > depth) this.#rollbackTransaction(owner);
			throw error;
		}
	}

	// ---------- marks: squash or bail everything since a point ----------

	mark(): string {
		if (this.busy) throw new HistoryError("marks are set between entries");
		const id = `mark_${++this.#seq}`;
		this.#marks.set(id, {
			undo: [...this.#undo],
			redo: [...this.#redo],
			doc: this.#doc,
		});
		return id;
	}

	/** Merge the entries recorded since the mark into one. */
	squashToMark(markId: string, meta?: EntryMeta): HistoryEntry | undefined {
		const mark = this.#readMark(markId);
		// The mark can outlive a branch change, an amendment or eviction of old entries.
		// Only collapse entries still connected to its original document.
		const start = this.#undo.findIndex((entry) => entry.before === mark.doc);
		if (start < 0 && this.#doc !== mark.doc)
			throw new HistoryError(
				"the marked document is no longer on the current undo path",
			);
		this.#marks.delete(markId);
		if (this.#doc === mark.doc || start < 0) return undefined;
		const since = this.#undo.slice(start);
		const first = since[0] as HistoryEntry;
		const last = since.at(-1) as HistoryEntry;
		const entry = this.#entry(
			meta ?? first,
			first.before,
			last.after,
			since.flatMap((e) => e.commands),
		);
		this.#undo.length = start;
		this.#undo.push(entry);
		return entry;
	}

	/** Throw away the entries since the mark (they do not go to redo) and return to the marked document. */
	bailToMark(markId: string): void {
		const mark = this.#readMark(markId);
		if (this.#doc !== mark.doc) this.#guard?.(mark.doc, "undo");
		this.#marks.delete(markId);
		this.#undo = [...mark.undo];
		this.#redo = [...mark.redo];
		this.#moveTo(mark.doc, "undo");
	}

	#readMark(id: string): Mark {
		const mark = this.#marks.get(id);
		if (!mark) throw new HistoryError(`mark "${id}" does not exist`);
		this.#requireIdle();
		return mark;
	}

	// ---------- undo and redo ----------

	/** Undo the newest entry, or its whole group. Returns the undone entries, newest first. */
	undo(): HistoryEntry[] {
		return this.#step("undo", this.#undo, this.#redo, (e) => e.before);
	}

	/** Redo the next entry, or its whole group. Returns the redone entries, oldest first. */
	redo(): HistoryEntry[] {
		return this.#step("redo", this.#redo, this.#undo, (e) => e.after);
	}

	/** Moves the newest entry of `from` and its group to `to`; the last one moved says which document is next. */
	#step(
		reason: "undo" | "redo",
		from: HistoryEntry[],
		to: HistoryEntry[],
		docOf: (e: HistoryEntry) => VideoDocument,
	): HistoryEntry[] {
		this.#requireIdle(`before ${reason}`);
		const moved = this.#peekGroup(from);
		const last = moved.at(-1);
		if (!last) return [];
		const next = docOf(last);
		this.#guard?.(next, reason);
		from.length -= moved.length;
		to.push(...moved);
		this.#moveTo(next, reason);
		return moved;
	}

	/** The newest entry of the stack and the rest of its group, newest first; the stack is not changed. */
	#peekGroup(stack: readonly HistoryEntry[]): HistoryEntry[] {
		const top = stack.at(-1);
		if (!top) return [];
		const out = [top];
		for (let i = stack.length - 2; i >= 0; i--) {
			const e = stack[i] as HistoryEntry;
			if (top.group === undefined || e.group !== top.group) break;
			out.push(e);
		}
		return out;
	}

	clear(): void {
		this.#requireIdle();
		this.#undo = [];
		this.#redo = [];
		this.#marks.clear();
	}

	/**
	 * Starts over from `doc` (read again from outside: a draft project re-imported from its CapCut draft, #1376): no
	 * entries, `doc` is the committed document. Not a change the history records, so the commit guard is not asked;
	 * `committed` (reason `reset`) tells listeners to save and redraw.
	 */
	reset(doc: VideoDocument): void {
		this.clear();
		this.#moveTo(doc, "reset");
	}

	// ---------- asynchronous results ----------

	/**
	 * A long job finished: put its asset into the current document AND into every stored snapshot that
	 * still holds the placeholder (fillPlaceholder rule), so undo and redo keep the result. Snapshots without
	 * the placeholder stay as they are. No entry is recorded; a "committed" event fires when the current
	 * document changed, so the result is saved.
	 */
	writeBack(
		placeholderId: string,
		asset: Asset,
		proposal: SegmentProposal = {},
	): WriteBackResult {
		const kinds = this.#runner.kinds;
		let updated = 0;
		let skipped = 0;
		const map = remembered((doc: VideoDocument): VideoDocument => {
			const filled = fillPlaceholder(
				doc,
				kinds,
				placeholderId,
				asset,
				proposal,
			);
			if (!filled) return doc;
			if (validateDocument(filled, kinds, doc).length > 0) {
				skipped++;
				return doc;
			}
			updated++;
			return filled;
		});
		const remap = (e: HistoryEntry): HistoryEntry => {
			const before = map(e.before);
			const after = map(e.after);
			return before === e.before && after === e.after
				? e
				: { ...e, before, after, changes: diffDocuments(before, after) };
		};
		this.#undo = this.#undo.map(remap);
		this.#redo = this.#redo.map(remap);
		for (const [id, m] of this.#marks)
			this.#marks.set(id, {
				doc: map(m.doc),
				undo: m.undo.map(remap),
				redo: m.redo.map(remap),
			});
		if (this.#gesture)
			this.#gesture = { ...this.#gesture, base: map(this.#gesture.base) };
		for (let i = 0; i < this.#tx.length; i++) {
			const f = this.#tx[i] as TxFrame;
			this.#tx[i] = { ...f, base: map(f.base) };
		}
		const current = map(this.#doc);
		if (current !== this.#doc) this.#moveTo(current, "write_back");
		return { updated, skipped };
	}

	// ---------- recording ----------

	#entry(
		meta: EntryMeta,
		before: VideoDocument,
		after: VideoDocument,
		commands: readonly string[],
	): HistoryEntry {
		return {
			id: `h_${++this.#seq}`,
			actor: meta.actor,
			label: meta.label,
			...(meta.group !== undefined ? { group: meta.group } : {}),
			commands,
			before,
			after,
			changes: diffDocuments(before, after),
		};
	}

	/** Store a finished change: into the open transaction, as an amendment, or as a new entry. */
	#record(
		before: VideoDocument,
		after: VideoDocument,
		meta: EntryMeta,
		commands: readonly string[],
		amend: boolean,
	): HistoryEntry | undefined {
		const frame = this.#tx.at(-1);
		if (frame) {
			frame.commands.push(...commands);
			this.#emitUpdated(before, after);
			return undefined;
		}
		const last = this.#undo.at(-1);
		let entry: HistoryEntry;
		let reason: CommitReason = "commit";
		if (amend && last && last.after === before) {
			entry = {
				...last,
				commands: [...last.commands, ...commands],
				after,
				changes: diffDocuments(last.before, after),
			};
			this.#undo[this.#undo.length - 1] = entry;
			reason = "amend";
		} else {
			entry = this.#entry(meta, before, after, commands);
			this.#undo.push(entry);
			if (this.#maxEntries > 0 && this.#undo.length > this.#maxEntries)
				this.#undo.splice(0, this.#undo.length - this.#maxEntries);
		}
		this.#redo = [];
		this.#emitCommitted(reason, before, after, entry);
		return entry;
	}

	#emitCommitted(
		reason: CommitReason,
		before: VideoDocument,
		after: VideoDocument,
		entry?: HistoryEntry,
	): void {
		if (this.#committed.size === 0) return;
		const event: CommittedEvent = {
			reason,
			...change(before, after),
			...(entry ? { entry } : {}),
		};
		for (const listener of this.#committed) listener(event);
	}

	#emitUpdated(before: VideoDocument, after: VideoDocument): void {
		if (this.#updated.size === 0) return;
		const event = change(before, after);
		for (const listener of this.#updated) listener(event);
	}
}
