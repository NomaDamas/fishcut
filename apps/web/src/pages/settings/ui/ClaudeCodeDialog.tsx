// The dialog that connects this computer's Claude Code to the AI 작업실 (#2826): the next thing that is missing, then what
// connecting it means. Claude Code is installed, updated and signed in to outside Fishcut (its page, a terminal), so the
// dialog looks again until that is done. The daemon tells the plan's name and nothing of who it is.
import {
	CLAUDE_CODE,
	type ClaudeCodeStatus,
	type PiAgentProvider,
} from "@fishcut/core/agent";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { daemon, useCli } from "@/shared/api";
import {
	canManageProviders,
	errorMessage,
	openSettings,
	saveProvider,
} from "@/shared/lib";
import { Button, buttonClass, LoaderIcon } from "@/shared/ui";
import {
	type ConnectionDialogProps,
	closeLabel,
	Failure,
	working,
} from "./ModelConnectionDialogs.tsx";
import s from "./ModelConnections.module.css";
import { claudeTerms } from "./model-services.ts";
import { SettingDialog, TerminalCommand } from "./SettingDialog.tsx";

const LOOK_AGAIN_MS = 2000;
const SETUP_PAGE = "https://code.claude.com/docs/ko/setup";

interface Step {
	about(status: ClaudeCodeStatus): string;
	command?: string;
	waiting: string;
}
/** What the person does first, by what is missing. */
const STEPS: Readonly<
	Record<Exclude<ClaudeCodeStatus["state"], "ready">, Step>
> = {
	missing: {
		about: () =>
			"AI 작업실이 이 컴퓨터의 Claude Code를 실행해 Claude로 일합니다. 먼저 Claude Code를 설치하세요.",
		waiting: "설치를 마치면 바로 다음으로 넘어갑니다.",
	},
	old: {
		about: ({ version, needs }) =>
			`설치된 Claude Code가 오래됐습니다${version ? `(${version})` : ""}. 실행할 일을 먼저 묻는 기능에 ${needs} 이상이 필요합니다.`,
		command: "claude update",
		waiting: "업데이트를 마치면 바로 다음으로 넘어갑니다.",
	},
	signed_out: {
		about: () =>
			"Claude Code에 로그인하세요. 로그인은 Claude Code가 받고, Fishcut은 로그인 정보를 읽거나 저장하지 않습니다.",
		command: "claude auth login",
		waiting: "로그인을 마치면 바로 다음으로 넘어갑니다.",
	},
};

const Waiting = ({ children }: { children: string }) => (
	<p
		className={s.waiting}
		role="status"
		data-testid="model-claude-code-waiting"
	>
		<LoaderIcon spinning />
		{children}
	</p>
);

export function ClaudeCodeDialog({
	change,
	onClose,
	onDone,
	onKey,
}: ConnectionDialogProps & {
	/** The person wants an Anthropic API key instead. */
	onKey(): void;
}) {
	const desktop = canManageProviders();
	const cli = useCli();
	const { busy, error, send, reread } = change;
	const [status, setStatus] = useState<ClaudeCodeStatus>();
	const [unread, setUnread] = useState<string | null>(null);
	const state = status?.state;
	const ready = state === "ready";
	const done = useRef(onDone);
	done.current = onDone;
	useEffect(() => {
		if (ready) return;
		let timer: ReturnType<typeof setTimeout>;
		let live = true;
		const look = async () => {
			try {
				const { claude_code: now } = await daemon.claudeCode();
				// connected before, and it answers again: there is nothing to agree to
				const again =
					now.connected && now.state === "ready"
						? await daemon.agentProviders()
						: undefined;
				if (!live) return;
				if (again) return done.current(again);
				setStatus(now);
				setUnread(null);
			} catch (e) {
				if (!live) return;
				setUnread(errorMessage(e));
			}
			timer = setTimeout(() => void look(), LOOK_AGAIN_MS);
		};
		void look();
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [ready]);
	const last = useRef<HTMLDivElement>(null);
	// the button that had the focus goes with its step, and a dialog without the focus hears no key
	useLayoutEffect(() => {
		if (state)
			last.current
				?.closest("dialog")
				?.querySelector<HTMLElement>("[data-autofocus]")
				?.focus();
	}, [state]);
	const step = state && state !== "ready" ? STEPS[state] : undefined;
	return (
		<SettingDialog
			title="Claude 연결"
			description={
				step && status
					? step.about(status)
					: ready
						? `이 컴퓨터의 Claude Code에 로그인돼 있습니다${status?.account ? `(${status.account.name})` : ""}. AI 작업실에서 Claude를 고르면 Claude Code가 그 대화의 일을 합니다.`
						: undefined
			}
			onClose={onClose}
			data-testid="model-claude-code-dialog"
			footer={
				<>
					<Button
						onClick={onClose}
						{...(state ? {} : { "data-autofocus": true })}
					>
						{closeLabel(busy)}
					</Button>
					{state === "missing" ? (
						<a
							className={buttonClass({ variant: "primary" })}
							href={SETUP_PAGE}
							target="_blank"
							rel="noreferrer"
							data-autofocus
							data-testid="model-claude-code-setup"
						>
							설치 안내 열기
						</a>
					) : null}
					{!ready ? null : desktop ? (
						<Button
							variant="primary"
							data-autofocus
							disabled={busy}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={() =>
								send(
									{ id: CLAUDE_CODE, doing: "연결 중…" },
									() => saveProvider({ id: CLAUDE_CODE }),
									onDone,
								)
							}
							data-testid="model-claude-code-connect"
						>
							{busy ? change.about.doing : "연결"}
						</Button>
					) : (
						<Button
							disabled={busy}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={() => reread(CLAUDE_CODE, isConnected, onDone)}
							data-testid="model-reread"
						>
							다시 읽기
						</Button>
					)}
				</>
			}
		>
			{status && ready ? (
				<ul className={s.terms} data-testid="model-claude-code-terms">
					{claudeTerms(status).map((term) => (
						<li key={term}>{term}</li>
					))}
				</ul>
			) : null}
			{ready && !desktop ? (
				<TerminalCommand
					help="브라우저 탭에서는 연결할 수 없습니다. 터미널에서 실행하세요."
					command={cli.command(`agent providers login ${CLAUDE_CODE}`)}
					autoFocus
					data-testid="model-claude-code-command"
				/>
			) : null}
			{step?.command ? (
				<TerminalCommand
					help="터미널에서 실행하세요."
					command={step.command}
					foreign
					autoFocus
					data-testid="model-claude-code-command"
				/>
			) : null}
			{ready ? null : (
				<Waiting>{step?.waiting ?? "Claude Code를 확인하는 중…"}</Waiting>
			)}
			<Failure>{error ?? unread}</Failure>
			<div className={s.others} ref={last}>
				<button type="button" onClick={onKey}>
					API 키로 쓰기
				</button>
				<button
					type="button"
					onClick={() => {
						onClose();
						openSettings("agents");
					}}
				>
					터미널의 Claude Code에서 Fishcut 쓰기
				</button>
			</div>
		</SettingDialog>
	);
}

const isConnected = (providers: readonly PiAgentProvider[]) =>
	providers.some((p) => p.id === CLAUDE_CODE && p.configured);
