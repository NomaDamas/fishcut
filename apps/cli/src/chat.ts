// Interactive terminal entry. The daemon owns both the conversation and all
// mutations. A question alone should never create a project on disk.

import { createInterface } from "node:readline/promises";
import {
	CLAUDE_CODE,
	isPaidApproval,
	isPiThinkingLevel,
	PI_CLAUDE_NOT_USED,
	PI_THINKING_LEVELS,
	type PiAgentAction,
	type PiAgentCatalog,
	type PiAgentProvider,
	type PiAgentState,
	type PiThinkingLevel,
	piAgentActionLabel,
} from "@fishcut/core/agent";
import { safeExternalText } from "@fishcut/core/providers";
import {
	CliFailure,
	cliCommand,
	DaemonClient,
	defaultEndpoint,
} from "./client.ts";
import { PermissionPrompt } from "./permission.ts";
import { proposalLines } from "./template-proposal.ts";

const ACTION_STATUS_TEXT: Record<PiAgentAction["status"], string> = {
	running: "진행 중",
	done: "완료",
	failed: "실패",
};

function printable(value: string) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: model text must not send terminal commands
	return value.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");
}

const providersCommand = (...args: string[]) =>
	cliCommand(["agent", "providers", ...args]).next_command;

/** The command that connects this computer's Claude Code (#2826), in a build that runs it. */
async function claudeCommand(
	client: DaemonClient,
): Promise<string | undefined> {
	const { providers } = await client.requestOk("GET", "/api/agent/providers");
	return (providers as PiAgentProvider[]).some((p) =>
		p.connect.includes("claude_code"),
	)
		? `${providersCommand("login", CLAUDE_CODE, "--wait")} (이 컴퓨터의 Claude Code로 실행)`
		: undefined;
}

/** How to connect a model from this terminal: an account, a key, a server of one's own, or this computer's Claude Code. */
async function noModels(
	client: DaemonClient,
	hadClaude: boolean,
): Promise<string> {
	const claude = await claudeCommand(client);
	const server = JSON.stringify({
		base_url: "http://127.0.0.1:11434",
		discover_models: true,
	});
	return [
		...(hadClaude ? [PI_CLAUDE_NOT_USED] : []),
		"사용 가능한 모델이 없습니다. 아래 명령 하나로 모델을 연결한 뒤 다시 여세요.",
		`  구독 계정: ${providersCommand("login", "openai", "--wait")} (openai는 ChatGPT, 그 밖에 github-copilot, xai, kimi-coding, meta)`,
		...(claude ? [`  Claude: ${claude}`] : []),
		`  API 키: ${providersCommand("register", "<공급자 ID>", "--params", "-")} (표준 입력에 {"api_key":"..."})`,
		`  내 컴퓨터의 서버: ${providersCommand("register", "my-server", "--params", server)}`,
		`연결할 수 있는 공급자 ID: ${providersCommand("list", "--json")}`,
	].join("\n");
}

/** `yolo`: the first conversation runs in YOLO; `/new` starts one in the saved default (#2572). */
export async function chat(options: { yolo?: boolean } = {}): Promise<number> {
	let yolo = options.yolo === true;
	const client = new DaemonClient(defaultEndpoint({}));
	let base = "/api/agent/workspace";
	let scoped = "";
	let rl: ReturnType<typeof createInterface> | undefined;
	const request = async (method: string, suffix: string, body?: unknown) => {
		const reply = await client.requestOk(method, base + suffix + scoped, body);
		return reply.agent as PiAgentState;
	};
	try {
		await client.ensure({ start: true, notice: (line) => console.error(line) });
		const catalog = await client.requestOk("GET", "/api/agent/models");
		const hadClaude = catalog.claude_sign_in_not_used === true;
		if (!Array.isArray(catalog.models) || !catalog.models.length) {
			console.error(await noModels(client, hadClaude));
			return 1;
		}
		rl = createInterface({ input: process.stdin, output: process.stdout });
		console.log(
			"Fishcut  /effort <수준>  /new 새 대화  /analysis <링크> 영상 분석  /exit 종료",
		);
		if (yolo)
			console.log(
				"YOLO: 이 대화에서는 파일과 명령을 묻지 않고 실행합니다. Fishcut으로 시작한 유료 작업과 게시, 대본과 초안은 승인을 묻지만, 셸 명령이 그 확인을 피하는 것까지 막지는 못합니다.",
			);
		let active = false;
		let done = false;
		let thinkingOverride: PiThinkingLevel | null | undefined;
		rl.on("SIGINT", () => {
			if (active)
				void request("POST", "/cancel", {}).catch((error: unknown) =>
					console.error(
						`응답 중지에 실패했습니다: ${printable(safeExternalText(error))}`,
					),
				);
			else {
				done = true;
				rl?.close();
			}
		});
		rl.on("close", () => {
			done = true;
		});
		// A missing default is normal with multiple providers. Choose for this
		// terminal only; never change the user's saved default implicitly.
		const models = catalog.models as PiAgentCatalog["models"];
		let selected: string | undefined;
		if (!catalog.model) {
			if (hadClaude) {
				const claude = await claudeCommand(client);
				console.log(PI_CLAUDE_NOT_USED);
				if (claude) console.log(`Claude를 쓰려면: ${claude}`);
			}
			for (const [index, m] of models.entries())
				console.log(`${index + 1}. ${printable(m.label)} (${printable(m.id)})`);
			console.log("사용할 모델 번호 또는 ID를 입력하세요.");
			while (!done && !selected) {
				const choice = (await rl.question("model> ").catch(() => "")).trim();
				if (choice === "/exit" || done) return 0;
				selected =
					models.find((m) => m.id === choice)?.id ??
					(/^[1-9][0-9]*$/.test(choice)
						? models[Number(choice) - 1]?.id
						: undefined);
				if (!selected) console.error("목록에 있는 모델을 선택해 주세요.");
			}
		}
		let seen = 0;
		/** The 구성 제안 shown last, for `/template`; a conversation has one at a time. */
		let proposed: string | undefined;
		const showProposal = ({ template_proposal: proposal }: PiAgentState) => {
			const open = proposal && !proposal.made ? proposal : undefined;
			if (open && open.id !== proposed)
				console.log(
					[
						`구성 제안 @${printable(open.name)}`,
						...proposalLines(open),
						"/template 템플릿 만들기",
					].join("\n"),
				);
			proposed = open?.id;
		};
		/** A command of the terminal that the daemon may refuse: the reason is printed and the chat goes on. */
		const asked = async <T>(run: () => Promise<T>): Promise<T | undefined> => {
			try {
				return await run();
			} catch (error) {
				if (!(error instanceof CliFailure)) throw error;
				console.error(printable(error.error.message));
				return undefined;
			}
		};
		while (!done) {
			const line = await rl.question("fishcut> ").catch(() => "");
			let text = line.trim();
			if (!text || done) continue;
			if (text === "/exit") break;
			if (text === "/new") {
				base = "/api/agent/workspace";
				scoped = "";
				seen = 0;
				proposed = undefined;
				if (yolo)
					console.log("새 대화는 기본으로 저장된 권한 모드로 시작합니다.");
				yolo = false;
				continue;
			}
			if (
				text === "/effort" ||
				text.startsWith("/effort ") ||
				text === "/thinking" ||
				text.startsWith("/thinking ")
			) {
				const arg = text.split(/\s+/, 2)[1]?.trim();
				if (!arg) {
					const current =
						thinkingOverride === undefined
							? ((catalog.thinking_level as string | null | undefined) ??
								"기본값")
							: thinkingOverride === null
								? "기본값"
								: thinkingOverride;
					console.log(
						`현재 추론 강도: ${printable(String(current))} (선택: ${PI_THINKING_LEVELS.join(", ")}, default)`,
					);
				} else if (arg === "default" || arg === "reset") {
					thinkingOverride = null;
					console.log("추론 강도를 작업 공간 기본값으로 돌립니다.");
				} else if (isPiThinkingLevel(arg)) {
					thinkingOverride = arg;
					console.log(`추론 강도를 ${arg}(으)로 설정했습니다.`);
				} else {
					console.error(
						`지원하는 추론 강도: ${PI_THINKING_LEVELS.join(", ")}, default`,
					);
				}
				continue;
			}
			if (text === "/template") {
				const id = proposed;
				const made =
					id === undefined
						? undefined
						: await asked(() => request("POST", "/template", { id }));
				if (id === undefined) console.error("만들 구성 제안이 없습니다.");
				if (made) {
					console.log(
						`템플릿을 만들었습니다 @${printable(made.template_proposal?.name ?? "")}`,
					);
					showProposal(made);
				}
				continue;
			}
			// 영상 분석 as the start window does it: a new analysis begins with its link, one that is there is only opened
			let fresh = false;
			if (/^\/analysis(?:\s|$)/.test(text)) {
				const url = text.slice("/analysis".length).trim();
				const made = await asked(() =>
					client.requestOk("POST", "/api/projects", { analysis: { url } }),
				);
				if (!made) continue;
				const { id } = made.project as { id: string };
				base = `/api/projects/${encodeURIComponent(id)}/agent`;
				scoped = "";
				proposed = undefined;
				if (yolo) console.log("분석 프로젝트의 대화에는 권한 모드가 없습니다.");
				yolo = false;
				const state = await request("GET", "");
				seen = state.messages.length;
				if (made.created !== true) {
					console.log(`있던 분석을 엽니다 ${printable(url)}`);
					showProposal(state);
					continue;
				}
				fresh = true;
				text = url;
			}
			if (!scoped && base === "/api/agent/workspace") {
				const conversation = await request("POST", "/conversations", {});
				if (!conversation.conversation_id)
					throw new Error("대화를 시작하지 못했습니다.");
				scoped = `?conversation=${encodeURIComponent(conversation.conversation_id)}`;
				if (yolo) await request("PUT", "/permission-mode", { mode: "yolo" });
			}
			// Follow a turn, printing tool action transitions and each finished assistant message.
			let pending = "";
			const terminal = rl;
			const permission = new PermissionPrompt({
				terminal: !!process.stdin.isTTY && !!process.stdout.isTTY,
				print: (text) => console.log(text),
				ask: (prompt, signal) => terminal.question(prompt, { signal }),
				answer: async (id, body) => {
					await client.requestOk("POST", `${base}/approval${scoped}`, {
						id,
						...body,
					});
				},
				failed: (error, what) =>
					console.error(
						`${what}에 답하지 못했습니다: ${printable(error instanceof CliFailure ? error.error.message : safeExternalText(error))}`,
					),
			});
			const seenActions = new Map<string, PiAgentAction["status"]>();
			const emitActions = (actions?: PiAgentAction[]) => {
				for (const action of actions ?? []) {
					if (seenActions.get(action.id) === action.status) continue;
					seenActions.set(action.id, action.status);
					console.log(
						`  [${ACTION_STATUS_TEXT[action.status]}] ${printable(piAgentActionLabel(action))}`,
					);
				}
			};
			const follow = async (first: PiAgentState) => {
				let current = first;
				emitActions(current.actions);
				while (current.running && !done) {
					const waiting = current.pending_approval;
					permission.see(
						waiting && !isPaidApproval(waiting) ? waiting : undefined,
					);
					if (waiting && isPaidApproval(waiting) && waiting.id !== pending) {
						pending = waiting.id;
						console.log(
							"AI 작업실에서 비용을 확인하고 승인하거나 Ctrl+C로 중지하세요.",
						);
					}
					const settled = current.messages.length - 1;
					for (const message of current.messages.slice(seen, settled))
						if (message.role === "assistant")
							console.log(printable(message.text));
					seen = Math.max(seen, settled);
					await Bun.sleep(400);
					current = await request("GET", "");
					emitActions(current.actions);
				}
				if (done) await permission.close();
				else permission.see(undefined);
				emitActions(current.actions);
				for (const message of current.messages.slice(seen))
					if (message.role === "assistant")
						console.log(printable(message.text));
				seen = current.messages.length;
				return current;
			};
			const report = ({ error }: PiAgentState) => {
				if (error) console.error(printable(error));
			};
			// `active` stays set through the switch to the created project: `request` follows `base`, so Ctrl+C stops
			// whichever turn is running, the workspace turn first and then the project turn that carries the request on.
			active = true;
			try {
				const state = await follow(
					await request("POST", "/prompt", {
						text,
						...(selected && (scoped || fresh) ? { model: selected } : {}),
						...(thinkingOverride === undefined
							? {}
							: { thinking_level: thinkingOverride }),
					}),
				);
				if (!state.created_project_id || state.running) {
					report(state);
					showProposal(state);
				} else {
					console.log(`프로젝트 ${printable(state.created_project_id)}`);
					base =
						"/api/projects/" +
						encodeURIComponent(state.created_project_id) +
						"/agent";
					scoped = "";
					// The daemon starts that turn itself, and the copied transcript holds exactly the messages printed above.
					const project = await request("GET", "").catch((error: unknown) => {
						report(state);
						throw error;
					});
					// a request that did not go on there is explained by both conversations: say it once (#2778)
					if (!project.error) report(state);
					seen = Math.min(seen, project.messages.length);
					const went = await follow(project);
					report(went);
					showProposal(went);
				}
			} finally {
				active = false;
			}
		}
		return 0;
	} catch (error) {
		console.error(
			printable(
				error instanceof CliFailure
					? error.error.message
					: error instanceof Error
						? error.message
						: "Fishcut 대화에 실패했습니다.",
			),
		);
		return 1;
	} finally {
		rl?.close();
	}
}
