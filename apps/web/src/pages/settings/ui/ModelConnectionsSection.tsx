// The 연결된 서비스 card of 모델과 연결 (#2590, glossary 모델 연결): a line for each model service the AI 작업실 can use, and one
// more line whose menu connects another. Services that are not connected have no line. The daemon names the services and
// how each can be connected; a dialog (ModelConnectionDialogs) makes each change. Pi's own programs use the same
// connections, so the list is read again when the window gets the focus back.
import { CLAUDE_CODE, type PiAgentProvider } from "@fishcut/core/agent";
import { useCallback, useEffect, useState } from "react";
import { daemon } from "@/shared/api";
import { canManageProviders, errorMessage, saveProvider } from "@/shared/lib";
import { notifyAgentModelsChanged } from "@/shared/lib/agent-models.ts";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	Button,
	LoaderIcon,
	Skeleton,
	SkeletonRows,
	TerminalIcon,
} from "@/shared/ui";
import { ClaudeCodeDialog } from "./ClaudeCodeDialog.tsx";
import {
	ClaudeDialog,
	type ConnectionChange,
	LeaveServiceDialog,
	LookAgainDialog,
	ServerDialog,
	ServiceKeyDialog,
	SignInDialog,
	useChange,
} from "./ModelConnectionDialogs.tsx";
import {
	type ConnectionAction,
	claudeCode,
	connectEntries,
	connectionActions,
	connectionProblem,
	connections,
	connectionText,
	isConnection,
	LOCAL_SERVERS,
	type LocalServer,
	rowName,
	serviceLogo,
	signedInText,
} from "./model-services.ts";
import {
	AddRow,
	LogoTile,
	RowMenu,
	SettingCard,
	SettingRow,
} from "./SettingRow.tsx";

/** What a change does or did, under the name of the service it is about. */
interface Note {
	readonly id: string;
	readonly text: string;
	readonly failed?: boolean;
	/** The change is still under way. */
	readonly busy?: boolean;
}

type Asking =
	| { what: ConnectionAction; service: PiAgentProvider }
	| { what: "server"; preset: LocalServer | undefined }
	| { what: "claude" };

/** OpenAI did not confirm the end of a sign-in that left this Mac. */
const NOT_REVOKED =
	"OpenAI에는 알리지 못했습니다. ChatGPT 설정의 Security and login에서 Fishcut을 해제하세요.";

/** A browser tab sees that there is a key, not whether the command in the terminal has replaced it. */
const keySaved = () =>
	`${canManageProviders() ? "키를 저장했습니다" : "저장된 키가 있습니다"}. 맞는 키인지는 첫 대화에서 알 수 있습니다.`;
const modelsFound = (service: PiAgentProvider) =>
	`모델 ${service.models.length}개를 찾았습니다.`;
const connectedNow = (service: PiAgentProvider) =>
	`연결했습니다. ${connectionText(service)}`;

const noteText = ({ text, busy }: Note) =>
	busy ? (
		<>
			<LoaderIcon spinning inline size={12} /> {text}
		</>
	) : (
		text
	);

/** What a row can ask for: what its menu holds, or the way to Claude. */
type RowAsk = ConnectionAction | "claude";

/** The button of a service that gives no answers as it is. */
function rowButton(
	service: PiAgentProvider,
	runsClaude: boolean,
): { what: RowAsk; label: string } | undefined {
	if (service.not_used)
		return {
			what: "claude",
			label: runsClaude ? "Claude Code로 바꾸기" : "Claude 쓰기",
		};
	if (connectionProblem(service)) return { what: "claude", label: "다시 연결" };
	return service.configured ? undefined : { what: "key", label: "API 키 넣기" };
}

function ConnectionRow({
	service,
	note,
	runsClaude,
	busy,
	onPick,
}: {
	service: PiAgentProvider;
	note: Note | null;
	/** This build can run the computer's Claude Code. */
	runsClaude: boolean;
	/** Some service is being changed: nothing else can be. */
	busy: boolean;
	onPick(what: RowAsk): void;
}) {
	const Logo = service.not_used ? TerminalIcon : serviceLogo(service);
	const name = rowName(service);
	const actions = connectionActions(service);
	const problem = connectionProblem(service);
	const button = rowButton(service, runsClaude);
	const id = `model-service-${service.id}`;
	return (
		<SettingRow
			icon={
				<LogoTile>
					<Logo size={16} />
				</LogoTile>
			}
			name={name}
			description={
				note ? (
					<span
						role={note.failed ? "alert" : "status"}
						className={note.failed ? "warn" : undefined}
						data-testid={`${id}-note`}
					>
						{noteText(note)}
					</span>
				) : problem ? (
					<span className="warn">{problem}</span>
				) : (
					connectionText(service)
				)
			}
			data-testid={id}
			data-state={button ? "missing" : "connected"}
		>
			{button ? (
				<Button
					disabled={busy}
					onClick={() => onPick(button.what)}
					data-testid={`${id}-${button.what}`}
				>
					{button.label}
				</Button>
			) : null}
			{actions.length ? (
				<RowMenu
					label={name}
					disabled={busy}
					data-testid={`${id}-menu`}
					entries={actions}
					onPick={(what) => onPick(what as ConnectionAction)}
				/>
			) : null}
		</SettingRow>
	);
}

export function ModelConnectionsSection() {
	const [providers, setProviders] = useState<readonly PiAgentProvider[]>();
	const [error, setError] = useState<string>();
	const [note, setNote] = useState<Note | null>(null);
	const [asking, setAsking] = useState<Asking | null>(null);
	const change = useChange();
	const focused = useFocusRevision();
	const show = useCallback(
		(answer: { providers: readonly PiAgentProvider[] }) => {
			setProviders(answer.providers);
			setError(undefined);
		},
		[],
	);
	const failed = useCallback((e: unknown) => setError(errorMessage(e)), []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: read again when the window gets the focus back
	useEffect(
		() => whileLive(daemon.agentProviders(), show, failed),
		[focused, show, failed],
	);
	const open = (next: Asking | null) => {
		change.setError(null);
		setAsking(next);
	};
	const close = () => open(null);
	/** A change was made: the rows, every model picker, and what the changed row says of it. */
	const changed = (
		{ providers: now, revoked }: ConnectionChange,
		id: string,
		say?: (service: PiAgentProvider) => string,
	) => {
		show({ providers: now });
		notifyAgentModelsChanged();
		// a change can end after its dialog was closed and another one opened: that one stays
		setAsking((open) => (open === asking ? null : open));
		const service = now.find((p) => p.id === id && isConnection(p));
		const unrevoked = revoked === false;
		const noModel = service?.configured === true && !service.models.length;
		const text = [
			...(service && say ? [say(service)] : []),
			...(unrevoked ? [NOT_REVOKED] : []),
		].join(" ");
		setNote(text ? { id, text, failed: unrevoked || noModel } : null);
	};
	const signedInNow = (id: string) => {
		void daemon.agentProviders().then(
			(answer) => changed(answer, id, signedInText),
			(e) => {
				close();
				failed(e);
			},
		);
	};
	const ask = (what: RowAsk, service: PiAgentProvider) => {
		setNote(null);
		if (what === "claude") open({ what });
		else if (what === "models" && canManageProviders())
			change.send(
				{ id: service.id, doing: "모델 찾는 중…" },
				() => saveProvider({ id: service.id, discover_models: true }),
				(made) => changed(made, service.id, modelsFound),
			);
		else open({ what, service });
	};
	const connect = (pick: string) => {
		setNote(null);
		const [kind, id = ""] = pick.split(/:(.*)/s);
		const service = providers?.find((p) => p.id === id);
		if (kind === "claude") open({ what: "claude" });
		else if (kind === "server")
			open({
				what: "server",
				preset: LOCAL_SERVERS.find((s) => s.id === id),
			});
		else if (service)
			open({ what: kind === "sign-in" ? "sign-in" : "key", service });
	};
	const rows = providers && connections(providers);
	const runsClaude = !!providers && claudeCode(providers) !== undefined;
	const withKey = () => {
		const service = providers?.find((p) => p.id === "anthropic");
		open(service ? { what: "key", service } : null);
	};
	// a change tells its dialog how it goes, and its row when it has no dialog or outlived it
	const told: Note | null = asking
		? null
		: change.busy
			? { id: change.about.id, text: change.about.doing, busy: true }
			: change.error
				? { id: change.about.id, text: change.error, failed: true }
				: note;
	return (
		<>
			<SettingCard
				title="연결된 서비스"
				description="AI 작업실과 터미널의 Fishcut이 이 서비스의 모델로 일합니다."
				data-testid="model-services"
			>
				{error ? (
					<p className="setting-line warn" role="alert">
						{error}
					</p>
				) : rows === undefined ? (
					<Skeleton className="setting-line" label="연결을 읽는 중…">
						<SkeletonRows count={3} />
					</Skeleton>
				) : rows.length === 0 ? (
					<p className="setting-line" data-testid="model-services-empty">
						연결한 서비스가 없습니다. 구독 계정, API 키, 이 Mac에서 도는 모델을
						연결할 수 있습니다.
					</p>
				) : null}
				{rows?.map((service) => (
					<ConnectionRow
						key={service.id}
						service={service}
						note={told?.id === service.id ? told : null}
						runsClaude={runsClaude}
						busy={change.busy}
						onPick={(what) => ask(what, service)}
					/>
				))}
				{told && !rows?.some((p) => p.id === told.id) ? (
					<p
						className={told.failed ? "setting-line warn" : "setting-line"}
						role={told.failed ? "alert" : "status"}
						data-testid="model-services-note"
					>
						{noteText(told)}
					</p>
				) : null}
				{providers ? (
					<AddRow
						menuLabel="연결할 서비스"
						disabled={change.busy}
						entries={connectEntries(providers)}
						onPick={connect}
						data-testid="model-services-add"
					>
						서비스 연결
					</AddRow>
				) : null}
			</SettingCard>
			{asking?.what === "sign-in" ? (
				<SignInDialog
					service={asking.service}
					onClose={close}
					onConnected={() => signedInNow(asking.service.id)}
				/>
			) : asking?.what === "key" ? (
				<ServiceKeyDialog
					service={asking.service}
					change={change}
					onClose={close}
					onDone={(made) => changed(made, asking.service.id, keySaved)}
				/>
			) : asking?.what === "server" ? (
				<ServerDialog
					preset={asking.preset}
					providers={providers ?? []}
					change={change}
					onClose={close}
					onDone={(made, id) => changed(made, id, modelsFound)}
				/>
			) : asking?.what === "models" ? (
				<LookAgainDialog
					service={asking.service}
					change={change}
					onClose={close}
					onDone={(made) => changed(made, asking.service.id, modelsFound)}
				/>
			) : asking?.what === "remove" ? (
				<LeaveServiceDialog
					service={asking.service}
					change={change}
					onClose={close}
					onDone={(made) => changed(made, asking.service.id)}
				/>
			) : asking?.what === "claude" ? (
				runsClaude ? (
					<ClaudeCodeDialog
						change={change}
						onClose={close}
						onKey={withKey}
						onDone={(made) => changed(made, CLAUDE_CODE, connectedNow)}
					/>
				) : (
					<ClaudeDialog onClose={close} onKey={withKey} />
				)
			) : null}
		</>
	);
}
