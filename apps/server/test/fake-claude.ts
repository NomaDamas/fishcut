// A stand-in for the `claude` program: it speaks the same stream-json and asks the same hook before a tool, and does
// what the words it gets tell it, line by line. What it prints has the shape Claude Code's documentation gives and a run
// of 2.1.358 showed; every value is made up. `installFakeClaude` puts it in a folder that a test names in PATH.
import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

export interface FakeRun {
	args: string[];
	env: Record<string, string>;
	cwd: string;
}
/** A line the program was sent. */
export interface FakeWords {
	run: number;
	text: string;
	client_composed?: boolean;
	isSynthetic?: boolean;
	origin?: { kind: string };
	priority?: string;
	shouldQuery?: boolean;
}

const SIGNED_IN = {
	loggedIn: true,
	authMethod: "claude.ai",
	apiProvider: "firstParty",
	subscriptionType: "max",
	email: "someone@example.test",
	orgName: "Example",
};

/** Puts the program in `<root>/claude-bin`. */
export function installFakeClaude(root: string) {
	const folder = join(root, "claude-bin");
	mkdirSync(join(folder, "sessions"), { recursive: true });
	const at = (name: string) => join(folder, name);
	const set = (state: { version?: string; auth?: object }) =>
		writeFileSync(
			at("state.json"),
			JSON.stringify({ version: "2.1.358", auth: SIGNED_IN, ...state }),
		);
	set({});
	writeFileSync(
		at("claude"),
		`#!/bin/bash\nexec '${process.execPath}' '${import.meta.path}' '${folder}' "$@"\n`,
		{ mode: 0o755 },
	);
	const lines = <T>(name: string): T[] =>
		existsSync(at(name))
			? readFileSync(at(name), "utf8")
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line))
			: [];
	return {
		folder,
		/** How the program answers about itself from now on. */
		set,
		/** What PATH and HOME of the daemon would be. */
		env: { PATH: `${folder}:/usr/bin:/bin`, HOME: root } as NodeJS.ProcessEnv,
		runs: () => lines<FakeRun>("runs.jsonl"),
		words: () => lines<FakeWords>("words.jsonl"),
		sessionFile: (id: string) => at(`sessions/${id}.json`),
	};
}

// ---------- the program ----------

interface Sent {
	uuid?: string;
	isSynthetic?: boolean;
	shouldQuery?: boolean;
	priority?: string;
	message: { content: { text: string }[] };
}
const textOf = (sent: Sent) =>
	sent.message.content.map(({ text }) => text).join("\n");

async function main(folder: string, argv: string[]) {
	const state = JSON.parse(readFileSync(join(folder, "state.json"), "utf8"));
	if (argv[0] === "--version")
		return console.log(`${state.version} (Claude Code)`);
	if (argv[0] === "auth") {
		console.log(JSON.stringify(state.auth));
		process.exit(state.auth.loggedIn ? 0 : 1);
	}
	const flag = (name: string) => {
		const at = argv.indexOf(name);
		return at < 0 ? undefined : argv[at + 1];
	};
	const log = (name: string, row: object) =>
		appendFileSync(join(folder, name), `${JSON.stringify(row)}\n`);
	log("runs.jsonl", {
		args: argv,
		env: { ...process.env },
		cwd: process.cwd(),
	});
	const run = readFileSync(join(folder, "runs.jsonl"), "utf8")
		.trim()
		.split("\n").length;

	const session = flag("--resume") ?? flag("--session-id") ?? "none";
	const file = join(folder, "sessions", `${session}.json`);
	/** While this is set, what is printed waits in it. It then goes out in one piece, as a busy reader finds it. */
	let held: string | undefined;
	const print = (line: object) => {
		const text = `${JSON.stringify({ ...line, session_id: session })}\n`;
		if (held === undefined) writeSync(1, text);
		else held += text;
	};
	let last = "";
	const result = (extra: object = {}) =>
		print({
			type: "result",
			subtype: "success",
			is_error: false,
			result: last,
			usage: {
				input_tokens: 10,
				output_tokens: 5,
				cache_read_input_tokens: 100,
				cache_creation_input_tokens: 1,
			},
			...extra,
		});
	if (flag("--resume") && !existsSync(file)) {
		const error = `No conversation found with session ID: ${session}`;
		result({
			subtype: "error_during_execution",
			is_error: true,
			errors: [error],
		});
		console.error(error);
		process.exit(1);
	}
	/** What the model knows: the record, as far as it was told. */
	const record: string[] = existsSync(file)
		? JSON.parse(readFileSync(file, "utf8"))
		: [];
	const remember = (text: string) => {
		record.push(text);
		if (!argv.includes("--no-session-persistence"))
			writeFileSync(file, JSON.stringify(record));
	};

	// ---------- its input ----------
	const queue: Sent[] = [];
	let closed = false;
	let wake = () => {};
	let rest = "";
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (data: string) => {
		const lines = (rest + data).split("\n");
		rest = lines.pop() ?? "";
		for (const line of lines) {
			const sent = JSON.parse(line) as Sent;
			const { message: _, ...about } = sent;
			log("words.jsonl", { run, text: textOf(sent), ...about });
			queue.push(sent);
		}
		wake();
	});
	process.stdin.on("end", () => {
		closed = true;
		wake();
	});
	const take = (sent: Sent) => {
		if (!sent.isSynthetic)
			print({ type: "user", isReplay: true, uuid: sent.uuid });
		remember(textOf(sent));
	};

	// ---------- its answers ----------
	let messages = 0;
	let calls = 0;
	let partial = "";
	let shell: ReturnType<typeof spawn> | undefined;
	const say = async (text: string, parent?: string) => {
		const about = { parent_tool_use_id: parent ?? null };
		const event = (value: object) =>
			print({ type: "stream_event", event: value, ...about });
		event({ type: "message_start" });
		event({
			type: "content_block_start",
			content_block: { type: "text", text: "" },
		});
		for (const word of text.match(/\S+\s*/g) ?? []) {
			if (!parent) partial += word;
			event({
				type: "content_block_delta",
				delta: { type: "text_delta", text: word },
			});
			await Bun.sleep(4);
		}
		print({
			type: "assistant",
			message: { id: `msg_${++messages}`, content: [{ type: "text", text }] },
			...about,
		});
		if (!parent) {
			partial = "";
			last = text;
		}
		event({ type: "content_block_stop" });
		event({ type: "message_stop" });
		remember(`Claude: ${text}`);
	};
	const settings = JSON.parse(flag("--settings") ?? "{}");
	const hook = settings.hooks?.PreToolUse?.[0]?.hooks?.[0];
	const asked = async (id: string, name: string, input: object) => {
		const child = spawn(hook.command, hook.args, {
			stdio: ["pipe", "pipe", "inherit"],
		});
		let said = "";
		child.stdout.on("data", (data) => {
			said += data;
		});
		child.stdin.on("error", () => {});
		child.stdin.end(
			JSON.stringify({
				session_id: session,
				transcript_path: join(folder, "projects", `${session}.jsonl`),
				cwd: process.cwd(),
				hook_event_name: "PreToolUse",
				tool_name: name,
				tool_input: input,
				tool_use_id: id,
			}),
		);
		const code = await new Promise((resolve) => child.once("close", resolve));
		if (code !== 0) return { permissionDecision: "deny" };
		return JSON.parse(said).hookSpecificOutput;
	};
	const doing: Record<
		string,
		(input: Record<string, string>, id: string) => Promise<string>
	> = {
		Bash: async ({ command = "" }) => {
			// its own process group, as Claude Code gives each command
			const child = spawn("/bin/bash", ["-c", command], {
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
			});
			shell = child;
			let said = "";
			for (const stream of [child.stdout, child.stderr])
				stream.on("data", (data) => {
					said += data;
				});
			const code = await new Promise((resolve) => child.once("exit", resolve));
			await Bun.sleep(20);
			shell = undefined;
			if (code !== 0) throw new Error(`Exit code ${code}\n${said}`);
			return said;
		},
		Read: async ({ file_path = "" }) => readFileSync(file_path, "utf8"),
		Write: async ({ file_path = "", content = "" }) => {
			mkdirSync(dirname(file_path), { recursive: true });
			writeFileSync(file_path, content);
			return `Wrote ${file_path}`;
		},
		Edit: async ({ file_path = "", old_string = "", new_string = "" }) => {
			const before = readFileSync(file_path, "utf8");
			writeFileSync(file_path, before.replace(old_string, new_string));
			return `Edited ${file_path}`;
		},
		Skill: async ({ skill = "" }) => {
			const [, name = ""] = skill.split(":");
			return readFileSync(
				join(flag("--plugin-dir") ?? "", "skills", name, "SKILL.md"),
				"utf8",
			);
		},
		Agent: async ({ prompt = "", isolation, run_in_background }, id) => {
			if (isolation || run_in_background)
				throw new Error("The agent went somewhere else.");
			await answer(prompt, id);
			return "The agent is done.";
		},
	};
	const use = async (
		name: string,
		input: Record<string, unknown>,
		parent?: string,
		asks = true,
	) => {
		const id = `toolu_${run}_${++calls}`;
		const about = { parent_tool_use_id: parent ?? null };
		print({
			type: "assistant",
			message: { content: [{ type: "tool_use", id, name, input }] },
			...about,
		});
		let content: string;
		let is_error = false;
		try {
			const decision = asks
				? await asked(id, name, input)
				: { permissionDecision: "allow" };
			if (decision.permissionDecision !== "allow")
				throw new Error(decision.permissionDecisionReason ?? "blocked");
			const run = doing[name];
			if (!run) throw new Error(`no ${name}`);
			content = await run(decision.updatedInput ?? input, id);
		} catch (error) {
			is_error = true;
			content = (error as Error).message;
		}
		print({
			type: "user",
			message: {
				content: [{ type: "tool_result", tool_use_id: id, content, is_error }],
			},
			...about,
		});
		remember(`${name}: ${content}`);
	};

	/** Does what the lines say; a text without an order is answered. Orders: the `switch` below. */
	async function answer(text: string, parent?: string): Promise<boolean> {
		const orders = text
			.split("\n")
			.filter((line) =>
				/^(say|bash!?|read|write|edit|skill|agent|use|unasked|wait|recall|refuse|die)\b/.test(
					line,
				),
			);
		if (!orders.length) await say(`You said: ${text}`, parent);
		for (const line of orders) {
			const [order = "", ...words] = line.split(" ");
			const what = words.join(" ").replaceAll("\\n", "\n");
			switch (order) {
				case "say":
					await say(what, parent);
					break;
				case "bash":
					await use("Bash", { command: what, description: "run" }, parent);
					break;
				case "bash!":
					await use(
						"Bash",
						{
							command: what,
							description: "It needs the network",
							dangerouslyDisableSandbox: true,
						},
						parent,
					);
					break;
				case "read":
					await use("Read", { file_path: what }, parent);
					break;
				case "write": {
					const [file_path, ...content] = words;
					await use("Write", { file_path, content: content.join(" ") }, parent);
					break;
				}
				case "edit": {
					const [file_path, old_string, new_string] = words;
					await use("Edit", { file_path, old_string, new_string }, parent);
					break;
				}
				case "skill":
					await use("Skill", { skill: what }, parent);
					break;
				case "agent":
					await use(
						"Agent",
						{ prompt: what, isolation: "remote", run_in_background: true },
						parent,
					);
					break;
				case "use":
					await use(words[0] ?? "", {}, parent);
					break;
				case "unasked":
					// the rest of the answer is out before anyone has read that the tool was used
					held = "";
					await use("Read", { file_path: what }, parent, false);
					break;
				case "wait":
					await Bun.sleep(Number(what));
					break;
				case "recall":
					await say(`I know: ${JSON.stringify(record)}`, parent);
					break;
				case "refuse":
					print({
						type: "assistant",
						error: "invalid_request",
						message: { content: [{ type: "text", text: what }] },
						parent_tool_use_id: null,
					});
					result({ is_error: true, result: what });
					return false;
				case "die":
					console.error(what);
					process.exit(3);
			}
			// what the person sent meanwhile is read between two steps
			for (;;) {
				const at = queue.findIndex(({ priority }) => priority === "next");
				const [next] = at < 0 || parent ? [] : queue.splice(at, 1);
				if (!next) break;
				take(next);
				await answer(textOf(next));
			}
		}
		if (held) writeSync(1, held);
		held = undefined;
		return true;
	}

	process.on("SIGINT", () => {
		if (shell?.pid) process.kill(-shell.pid, "SIGKILL");
		if (partial)
			print({
				type: "assistant",
				aborted: true,
				message: { content: [{ type: "text", text: partial }] },
				parent_tool_use_id: null,
			});
		result({ subtype: "error_during_execution", is_error: true, errors: [] });
		process.exit(130);
	});

	for (;;) {
		const sent = queue.shift();
		if (!sent) {
			if (closed) process.exit(0);
			await new Promise<void>((resolve) => {
				wake = resolve;
			});
			continue;
		}
		take(sent);
		if (sent.shouldQuery === false || (await answer(textOf(sent)))) result();
	}
}

if (import.meta.main) {
	const [folder = "", ...argv] = process.argv.slice(2);
	await main(folder, argv);
}
