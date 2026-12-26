// The 외부 에이전트 연결 section of the settings (#2591, glossary 외부 에이전트 연결): a line for each outside agent (Claude Code,
// Codex, ...) with whether it reads Fishcut's skill. Connecting makes one link in the agent's skill folder
// (packages/core/external-agents); nothing that is not Fishcut's is ever replaced or removed.
//   - desktop app: 연결 asks the app's main process, which runs the bundled CLI's `external-agents connect`
//   - browser tab: it cannot, so the row copies the prompt with which the agent connects itself, and 연결 해제 shows the
//     command
// The links are read by the Fishcut that would make them: in the app the same CLI, since the window's daemon may belong to
// another program folder, and in a browser tab the daemon. They are read again when the window gets the focus back,
// because the agent or a terminal may have changed them meanwhile.
import type { ExternalAgentState } from "@fishcut/core/external-agents";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { daemon, useCli } from "@/shared/api";
import {
	canConnectExternalAgents,
	changeExternalAgent,
	copyText,
	desktopExternalAgents,
	type ExternalAgentAction,
	type ExternalAgentAnswer,
	errorMessage,
} from "@/shared/lib";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";
import {
	Button,
	ClaudeIcon,
	CopilotIcon,
	CursorIcon,
	GeminiIcon,
	type MenuEntry,
	OpenAiIcon,
	OpenCodeIcon,
	Skeleton,
	SkeletonRows,
	separator,
	TerminalIcon,
} from "@/shared/ui";
import { SettingDialog, TerminalCommand } from "./SettingDialog.tsx";
import { LogoTile, RowMenu, SettingCard, SettingRow } from "./SettingRow.tsx";

const LOGO: Record<string, (p: { size?: number }) => ReactNode> = {
	"claude-code": ClaudeIcon,
	codex: OpenAiIcon,
	cursor: CursorIcon,
	"gemini-cli": GeminiIcon,
	copilot: CopilotIcon,
	opencode: OpenCodeIcon,
};

/** The agent Fishcut knows no skill folder for: its row only copies a text. */
const OTHER = "other";

/** Why the CLI refused, in the page's words. Every link ends in `/fishcut`. */
const REFUSED: Record<string, (agent: ExternalAgentState) => string> = {
	app_not_installed: () =>
		"fishcut.app을 응용 프로그램 폴더로 옮겨 다시 연 뒤 연결하세요. 지금 자리에서는 링크가 곧 끊어집니다.",
	skill_conflict: (a) =>
		`${a.link}에 다른 것이 있어 그대로 두었습니다. 옮긴 뒤 다시 연결하세요.`,
	skill_other_program: (a) =>
		`${a.link}은 다른 폴더의 Fishcut에 연결돼 있습니다. 메뉴에서 이 Fishcut으로 바꾸세요.`,
	skill_broken_link: (a) =>
		`${a.link}은 Fishcut이 만든 링크가 아니라 그대로 두었습니다. 지운 뒤 다시 연결하세요.`,
	unsafe_path: (a) =>
		`홈 폴더부터 스킬 폴더 사이에 링크이거나 폴더가 아닌 것이 있어 ${a.link}을 만들거나 지우지 않았습니다.`,
	skill_missing: () =>
		"이 Fishcut에 연결할 스킬이 없습니다. 앱을 다시 설치하세요.",
};

const refusal = (agent: ExternalAgentState, answer: ExternalAgentAnswer) =>
	REFUSED[answer.code ?? ""]?.(agent) ??
	`바꾸지 못했습니다: ${answer.error ?? "이유를 받지 못했습니다"}`;

/** The line under the name. An agent that is not connected has none: its button says so. */
function describe(agent: ExternalAgentState): string | undefined {
	if (agent.id === OTHER)
		return "스킬 문서와 명령의 자리를 알려 주는 글을 복사해 붙입니다";
	if (agent.state === "connected")
		return agent.other_program
			? `다른 폴더의 Fishcut(${agent.other_program})`
			: agent.link;
	if (agent.state === "conflict")
		return `${agent.link}에 다른 것이 있습니다. 옮긴 뒤 연결하세요`;
	if (agent.state === "broken") return `${agent.link}이 가리키는 곳이 없습니다`;
	return undefined;
}

interface Note {
	readonly text: string;
	readonly failed?: boolean;
}

/** What the row says after a change. A disconnected row needs no words: its button is 연결 again. */
function outcome(
	agent: ExternalAgentState,
	action: ExternalAgentAction,
	answer: ExternalAgentAnswer,
): Note | undefined {
	if (!answer.ok) return { text: refusal(agent, answer), failed: true };
	if (action !== "disconnect")
		return {
			text: "연결했습니다. 새 세션에서 “fishcut으로 쇼츠 만들어 줘”처럼 부탁하세요.",
		};
	return answer.removed?.length
		? undefined
		: { text: "지울 Fishcut 링크가 없어 바꾼 것이 없습니다." };
}

type Pick = ExternalAgentAction | "prompt";

function AgentRow({
	agent,
	note,
	busy,
	onPick,
}: {
	agent: ExternalAgentState;
	note: Note | undefined;
	busy: boolean;
	onPick(what: Pick): void;
}) {
	const id = `external-agent-${agent.id}`;
	const desktop = canConnectExternalAgents();
	const Logo = LOGO[agent.id] ?? TerminalIcon;
	const { state } = agent;
	const connected = state === "connected";
	const item = (what: Pick, label: string): MenuEntry => ({
		kind: "item",
		id: what,
		label,
	});
	const prompt = item("prompt", "프롬프트 복사");
	const menu: MenuEntry[] = [
		...(desktop && agent.other_program && !agent.via
			? [item("replace", "이 Fishcut으로 바꾸기")]
			: []),
		prompt,
		// a link in another agent's folder is disconnected in that agent's row
		...(agent.removable.length && !agent.via
			? [
					separator,
					{ ...item("disconnect", "연결 해제"), danger: true } as MenuEntry,
				]
			: []),
	];
	const button = (what: Pick, label: string) => (
		<Button
			disabled={busy}
			onClick={() => onPick(what)}
			data-testid={`${id}-${what}`}
		>
			{label}
		</Button>
	);
	let control: ReactNode;
	if (agent.id === OTHER || (!desktop && state === "missing"))
		control = button("prompt", "프롬프트 복사");
	else
		control = (
			<>
				{connected ? (
					<span className="key-badge" data-state="connected">
						연결됨
					</span>
				) : state === "conflict" ? (
					<span className="key-badge" data-state="failed">
						확인 필요
					</span>
				) : desktop ? (
					state === "broken" ? (
						button("replace", "다시 연결")
					) : (
						button("connect", "연결")
					)
				) : (
					<span className="key-badge" data-state="failed">
						끊어짐
					</span>
				)}
				<RowMenu
					label={agent.name}
					disabled={busy}
					data-testid={`${id}-menu`}
					entries={menu}
					onPick={(what) => onPick(what as Pick)}
				/>
			</>
		);
	return (
		<SettingRow
			icon={
				<LogoTile>
					<Logo size={16} />
				</LogoTile>
			}
			name={agent.name}
			description={
				note ? (
					<span
						role={note.failed ? "alert" : "status"}
						className={note.failed ? "warn" : undefined}
						data-testid={`${id}-note`}
					>
						{note.text}
					</span>
				) : (
					describe(agent)
				)
			}
			data-testid={id}
			data-state={agent.id === OTHER ? undefined : state}
		>
			{control}
		</SettingRow>
	);
}

/** Asks before the link goes. A browser tab shows the command instead, and 다시 읽기 after it. */
function DisconnectDialog({
	agent,
	onClose,
	onDisconnect,
	onReread,
}: {
	agent: ExternalAgentState;
	onClose(): void;
	onDisconnect(): void;
	onReread(): void;
}) {
	const cli = useCli();
	const desktop = canConnectExternalAgents();
	return (
		<SettingDialog
			title={`${agent.name} 연결 해제`}
			description={`${agent.removable.join(", ")} 링크를 지웁니다. Fishcut과 만든 영상은 그대로입니다.${
				agent.shared_with.length
					? ` ${agent.shared_with.join(", ")}도 이 링크를 읽습니다.`
					: ""
			}`}
			onClose={onClose}
			data-testid="external-agent-dialog"
			footer={
				<>
					<Button data-autofocus onClick={onClose}>
						{desktop ? "취소" : "닫기"}
					</Button>
					{desktop ? (
						<Button
							className="setting-danger"
							onClick={onDisconnect}
							data-testid="external-agent-disconnect"
						>
							연결 해제
						</Button>
					) : (
						<Button onClick={onReread} data-testid="external-agent-reread">
							다시 읽기
						</Button>
					)}
				</>
			}
		>
			{desktop ? null : (
				<TerminalCommand
					help="브라우저 탭에서는 해제할 수 없습니다. 터미널에서 실행하세요."
					command={cli.command(`external-agents disconnect ${agent.id}`)}
					data-testid="external-agent-command"
				/>
			)}
		</SettingDialog>
	);
}

export function ExternalAgentsSection() {
	const [agents, setAgents] = useState<readonly ExternalAgentState[]>();
	const [error, setError] = useState<string>();
	const [notes, setNotes] = useState<Record<string, Note | undefined>>({});
	/** The agents whose change is running or waits for the one before it: they share links, so one goes at a time. */
	const [busy, setBusy] = useState<readonly string[]>([]);
	const queue = useRef(Promise.resolve());
	const [leavingId, setLeavingId] = useState<string>();
	const focused = useFocusRevision();
	const reads = useRef({ started: 0, shown: 0 });
	const read = useCallback(async () => {
		const turn = ++reads.current.started;
		const answer = await desktopExternalAgents()
			.then((own) => own ?? daemon.externalAgents())
			.catch(errorMessage);
		// an answer that comes after a later one is old
		if (turn < reads.current.shown) return;
		reads.current.shown = turn;
		if (typeof answer === "string") return setError(answer);
		setAgents(answer.agents);
		setError(undefined);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: read again when the window gets the focus back
	useEffect(() => {
		// what a row said of the last press would hide what is read now
		setNotes({});
		void read();
	}, [focused, read]);
	const say = (id: string, note: Note | undefined) =>
		setNotes((all) => ({ ...all, [id]: note }));
	/** The CLI through the app's main process; the links are read again whatever it answered. */
	const change = (agent: ExternalAgentState, action: ExternalAgentAction) => {
		setBusy((ids) => [...ids, agent.id]);
		say(agent.id, undefined);
		queue.current = queue.current.then(async () => {
			const answer = await changeExternalAgent(action, agent.id).catch(
				(e): ExternalAgentAnswer => ({ ok: false, error: errorMessage(e) }),
			);
			await read();
			say(agent.id, outcome(agent, action, answer));
			setBusy((ids) => ids.filter((id) => id !== agent.id));
		});
	};
	const copyPrompt = async (agent: ExternalAgentState) => {
		const copied = await copyText(agent.prompt);
		say(agent.id, {
			text: copied
				? `프롬프트를 복사했습니다. ${agent.id === OTHER ? "쓰는 에이전트" : agent.name}에 붙여 넣으세요.`
				: "복사하지 못했습니다. 다시 눌러 주세요.",
			failed: !copied,
		});
	};
	const pick = (agent: ExternalAgentState, what: Pick) => {
		if (what === "prompt") void copyPrompt(agent);
		else if (what === "disconnect") setLeavingId(agent.id);
		else change(agent, what);
	};
	// the dialog names the links of the last read, and goes with the last of them
	const leaving = agents?.find((a) => a.id === leavingId && a.removable.length);
	return (
		<div data-testid="external-agents">
			<SettingCard description="연결하면 스킬 폴더에 Fishcut 링크가 하나 생깁니다. Codex부터 OpenCode까지는 같은 폴더를 읽어 함께 연결됩니다.">
				{error ? (
					<p className="setting-line warn" role="alert">
						{error}
					</p>
				) : agents === undefined ? (
					<Skeleton className="setting-line" label="연결 상태를 읽는 중…">
						<SkeletonRows count={6} />
					</Skeleton>
				) : null}
				{agents?.map((agent) => (
					<AgentRow
						key={agent.id}
						agent={agent}
						note={notes[agent.id]}
						busy={busy.includes(agent.id)}
						onPick={(what) => pick(agent, what)}
					/>
				))}
			</SettingCard>
			{leaving ? (
				<DisconnectDialog
					agent={leaving}
					onClose={() => setLeavingId(undefined)}
					onDisconnect={() => {
						setLeavingId(undefined);
						change(leaving, "disconnect");
					}}
					onReread={() => {
						setLeavingId(undefined);
						void read();
					}}
				/>
			) : null}
		</div>
	);
}
