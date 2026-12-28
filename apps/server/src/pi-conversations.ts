// Pi owns journal contents. The existing project's journal stays in its original
// directory; new conversations each have an isolated Pi session directory.
import { createHash, randomUUID } from "node:crypto";
import {
	createReadStream,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type {
	AgentSession,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
	CLAUDE_CODE,
	type PiAgentState,
	type PiConversationSummary,
	splitRequest,
} from "@fishcut/core/agent";
import { truthy } from "@fishcut/core/kernel";
import { apiError } from "./errors.ts";
import { atomicWriteFile } from "./storage.ts";

type Pi = Pick<
	typeof import("@earendil-works/pi-coding-agent"),
	"SessionManager" | "CURRENT_SESSION_VERSION"
>;
type Manager = typeof SessionManager;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const DEFAULT_CONVERSATION = "default";
const NEW_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const missing = () =>
	apiError(
		404,
		"pi_conversation_not_found",
		"이 프로젝트에서 대화를 찾을 수 없습니다.",
	);

/** What a person reads of one journal message; thinking, tool calls, tool results and a failed answer are not it. */
export function visibleMessage(
	message: AgentSession["messages"][number],
): PiAgentState["messages"][number] | undefined {
	if (message.role !== "user" && message.role !== "assistant") return;
	if (message.role === "assistant" && message.stopReason === "error") return;
	const text =
		typeof message.content === "string"
			? message.content
			: message.content
					.filter((part) => part.type === "text")
					.map((part) => part.text)
					.join("");
	const byClaude =
		message.role === "assistant" && message.provider === CLAUDE_CODE;
	if (text)
		return {
			role: message.role,
			text,
			...(byClaude ? { by: CLAUDE_CODE } : {}),
		};
}

const oneLine = (text: string, length: number) =>
	text.trim().replace(/\s+/g, " ").slice(0, length);

/**
 * The newest visible message of a journal, found from the end of the file: what a list of videos shows under each one
 * (#2520). A line that a stopped daemon left half written is passed over, as Pi's own reader does.
 */
function lastMessage(path: string): PiConversationSummary["last_message"] {
	const journal = readFileSync(path, "utf8");
	for (let end = journal.length; end > 0; ) {
		const start = journal.lastIndexOf("\n", end - 1) + 1;
		const line = journal.slice(start, end);
		end = start - 1;
		if (!line.includes('"message"')) continue;
		let said: ReturnType<typeof visibleMessage> | false;
		try {
			const row = JSON.parse(line);
			said = row.type === "message" && visibleMessage(row.message);
		} catch {
			continue;
		}
		const text = said && oneLine(said.text, 160);
		if (said && text) return { role: said.role, text };
	}
}

export function validConversation(id: string): boolean {
	return id === DEFAULT_CONVERSATION || NEW_ID.test(id);
}

export class PiConversations {
	constructor(private readonly dataDir: string) {}
	#dir(project: string) {
		return join(this.dataDir, "pi-sessions", hash(project));
	}
	#original(dir: string): string | undefined {
		const path = join(dir, "original.json");
		if (!existsSync(path)) return;
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (
			typeof value !== "string" ||
			!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(value)
		)
			throw new Error("Invalid original journal identifier");
		return value;
	}
	create(project: string): string {
		const group = join(this.#dir(project), "conversations");
		mkdirSync(group, { recursive: true, mode: 0o700 });
		const id = randomUUID();
		mkdirSync(join(group, id), { mode: 0o700 });
		return id;
	}
	// Pi's open() migrates pre-current files in place. Preserve the original
	// bytes and continue such a journal in a private working copy instead.
	async #openSaved(pi: Pi, dir: string, file: string): Promise<SessionManager> {
		const copies = join(dir, "upgraded");
		const copy = join(copies, basename(file));
		if (existsSync(copy)) return pi.SessionManager.open(copy, copies, "/");
		const stream = createReadStream(file, { encoding: "utf8" });
		const lines = createInterface({ input: stream, crlfDelay: Infinity });
		let version: unknown;
		try {
			for await (const line of lines) {
				if (!line.trim()) continue;
				const header = JSON.parse(line);
				if (header.type !== "session")
					throw new Error("Invalid Pi journal header");
				version = header.version;
				break;
			}
		} finally {
			lines.close();
			stream.destroy();
		}
		if (version === pi.CURRENT_SESSION_VERSION)
			return pi.SessionManager.open(file, dir, "/");
		if (typeof version === "number" && version > pi.CURRENT_SESSION_VERSION)
			throw new Error("Unsupported newer Pi journal");
		mkdirSync(copies, { recursive: true, mode: 0o700 });
		if (!existsSync(copy))
			atomicWriteFile(copy, readFileSync(file, "utf8"), 0o600);
		return pi.SessionManager.open(copy, copies, "/");
	}
	async #roots(pi: Manager, dir: string) {
		const files = await pi.list("/", dir);
		// Match continueRecent's file modification order, including ties in
		// directory order. Pi list() itself sorts on message activity instead.
		const names = new Map(readdirSync(dir).map((name, i) => [name, i]));
		return files
			.map((f) => ({
				info: f,
				mtime: statSync(f.path).mtimeMs,
				order: names.get(basename(f.path)) ?? 0,
			}))
			.sort((a, b) => b.mtime - a.mtime || a.order - b.order)
			.map((f) => f.info);
	}
	async open(pi: Pi, project: string, id: string): Promise<SessionManager> {
		if (!validConversation(id)) throw missing();
		const dir = this.#dir(project);
		if (id !== DEFAULT_CONVERSATION) {
			const folder = join(dir, "conversations", id);
			if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory())
				throw missing();
			const saved = (await pi.SessionManager.list("/", folder)).find(
				(f) => f.id === id,
			);
			return saved
				? this.#openSaved(pi, folder, saved.path)
				: pi.SessionManager.create("/", folder, { id });
		}
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const files = await this.#roots(pi.SessionManager, dir);
		const original = this.#original(dir) ?? files[0]?.id;
		const saved = files.find((f) => f.id === original);
		const selected = original ?? randomUUID();
		if (!this.#original(dir))
			atomicWriteFile(
				join(dir, "original.json"),
				JSON.stringify(selected),
				0o600,
			);
		return saved
			? this.#openSaved(pi, dir, saved.path)
			: pi.SessionManager.create("/", dir, { id: selected });
	}
	/**
	 * Pi writes a journal's file only once it holds a message. One that so far holds only the daemon's note is written
	 * here, in Pi's own form, so that it outlives the daemon. True: written, and `journal` does not know it, so it has to
	 * be opened again before anything else is added.
	 */
	keep(journal: SessionManager): boolean {
		const file = journal.getSessionFile();
		const header = journal.getHeader();
		if (!file || !header || existsSync(file)) return false;
		atomicWriteFile(
			file,
			[header, ...journal.getEntries()]
				.map((entry) => `${JSON.stringify(entry)}\n`)
				.join(""),
			0o600,
		);
		return true;
	}
	async #upgraded(pi: Manager, dir: string) {
		const copies = join(dir, "upgraded");
		return new Map(
			(existsSync(copies) ? await pi.list("/", copies) : []).map((f) => [
				f.id,
				f,
			]),
		);
	}
	async list(pi: Manager, project: string): Promise<PiConversationSummary[]> {
		const dir = this.#dir(project);
		if (!existsSync(dir)) return [];
		const files = await this.#roots(pi, dir);
		const original = this.#original(dir) ?? files[0]?.id;
		const first = files.find((f) => f.id === original);
		const row = (
			id: string,
			date: Date,
			file?: { path: string; firstMessage: string },
		): PiConversationSummary => ({
			id,
			project_id: project,
			title:
				(file && file.firstMessage !== "(no messages)"
					? oneLine(splitRequest(file.firstMessage).text, 100)
					: "") || "새 대화",
			updated_at: date.toISOString(),
			...truthy({ last_message: file && lastMessage(file.path) }),
		});
		const rows: PiConversationSummary[] = [];
		if (first) {
			const file = (await this.#upgraded(pi, dir)).get(first.id) ?? first;
			// A journal without a message is no conversation to go back to: a 새 판 made by a post keeps only the daemon's
			// note in one (#2793).
			if (file.messageCount)
				rows.push(row(DEFAULT_CONVERSATION, file.modified, file));
		}
		const group = join(dir, "conversations");
		if (existsSync(group)) {
			for (const entry of readdirSync(group, { withFileTypes: true })) {
				if (!entry.isDirectory() || !NEW_ID.test(entry.name)) continue;
				const folder = join(group, entry.name);
				const copies = await this.#upgraded(pi, folder);
				const saved =
					copies.get(entry.name) ??
					(await pi.list("/", folder)).find((f) => f.id === entry.name);
				rows.push(
					row(entry.name, saved?.modified ?? statSync(folder).birthtime, saved),
				);
			}
		}
		return rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
	}
}
