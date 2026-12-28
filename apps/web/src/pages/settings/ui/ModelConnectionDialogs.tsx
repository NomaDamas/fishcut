// The dialogs of 연결된 서비스 (ModelConnectionsSection, #2590): one asks for what a connection needs, makes it and hands the
// services back as the daemon has them after it.
//   - an account sign-in runs in the daemon (`/api/agent/sign-in`), which opens the browser; the page only follows it, so
//     it works in the app and in a browser tab
//   - every other change is taken on the daemon's socket only (#2464): the app's main process asks the person and runs the
//     CLI, a browser tab shows the command. A typed key leaves its field at once and no answer carries it back
import {
	CLAUDE_CODE,
	type PiAgentProvider,
	type PiAgentSignIn,
} from "@fishcut/core/agent";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { daemon, useCli } from "@/shared/api";
import {
	canManageProviders,
	openSettings,
	type ProviderAnswer,
	removeProvider,
	saveProvider,
} from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, LoaderIcon } from "@/shared/ui";
import s from "./ModelConnections.module.css";
import {
	canLeave,
	fromEnvironment,
	keyCost,
	keyPage,
	type LocalServer,
	rowName,
	serverAddress,
	serverId,
	serviceName,
	signedIn,
	subscription,
} from "./model-services.ts";
import { SettingDialog, TerminalCommand } from "./SettingDialog.tsx";

/** The services after a change. `revoked`: whether OpenAI confirmed the end of a ChatGPT sign-in it took away. */
export interface ConnectionChange {
	readonly providers: readonly PiAgentProvider[];
	readonly revoked?: boolean;
}

/** The service a change is about and what is done to it, for its row once no dialog says it. */
interface About {
	readonly id: string;
	readonly doing: string;
}

/**
 * The section's one change at a time. It goes on when the dialog that asked for it is closed, so nothing else may start
 * before it ends: two of them would write the same files in the order they happen to finish.
 */
export function useChange() {
	const { busy, error, setError, run } = useWork();
	const [about, setAbout] = useState<About>({ id: "", doing: "" });
	const start = (what: About, work: () => Promise<void>) => {
		setAbout(what);
		void run(work);
	};
	return {
		busy,
		error,
		setError,
		about,
		/** Makes the change through the app. */
		send: (
			what: About,
			request: () => Promise<ProviderAnswer>,
			done: (made: ConnectionChange) => void,
		) =>
			start(what, async () => {
				const answer = await request();
				if (answer.ok) done(answer);
				// 취소 in the app's own window is what the person chose, not a failure
				else if (answer.error !== "canceled")
					throw new Error(answer.error ?? "바꾸지 못했습니다");
			}),
		/** Looks whether the command in a terminal made it. */
		reread: (
			id: string,
			made: (providers: readonly PiAgentProvider[]) => boolean,
			done: (made: ConnectionChange) => void,
		) =>
			start({ id, doing: "읽는 중…" }, async () => {
				const answer = await daemon.agentProviders();
				if (!made(answer.providers))
					throw new Error(
						"아직 바뀌지 않았습니다. 터미널에서 명령을 실행한 뒤 다시 읽으세요.",
					);
				done(answer);
			}),
	};
}

export interface ConnectionDialogProps {
	change: ReturnType<typeof useChange>;
	onClose(): void;
	onDone(made: ConnectionChange): void;
}

/** The icon of a button that is off while its own press works. */
export const working = (busy: boolean) =>
	busy ? <LoaderIcon spinning /> : undefined;

/** The button that closes a dialog. It takes nothing back once the change is under way. */
export const closeLabel = (busy: boolean) =>
	canManageProviders() && !busy ? "취소" : "닫기";

export function Failure({ children }: { children: string | null }) {
	return children ? (
		<p className="warn setting-error" role="alert">
			{children}
		</p>
	) : null;
}

/** A JSON body as one shell word. */
const shellJson = (body: object) =>
	`'${JSON.stringify(body).replaceAll("'", "'\\''")}'`;

function SecretField({
	name,
	field,
	placeholder,
	autoFocus,
	onEnter,
	onEscape,
	"data-testid": testId,
}: {
	/** Its label's `id`, or its own name when it stands alone in the dialog. */
	name: { id: string } | { "aria-label": string };
	/** Read when it is sent: the value is in no state of the page. */
	field: RefObject<HTMLInputElement | null>;
	placeholder: string;
	autoFocus?: boolean;
	onEnter(): void;
	onEscape(): void;
	"data-testid": string;
}) {
	return (
		<input
			ref={field}
			className="field-input"
			type="password"
			autoComplete="off"
			spellCheck={false}
			placeholder={placeholder}
			{...name}
			{...(autoFocus ? { "data-autofocus": true } : {})}
			data-testid={testId}
			onKeyDown={fieldKeys(onEnter, onEscape)}
		/>
	);
}

/** Enter in a field sends the form. The dialog leaves Escape to a field, so the field closes it. */
const fieldKeys =
	(onEnter: () => void, onEscape: () => void) =>
	(e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter();
		if (e.key !== "Escape") return;
		e.preventDefault();
		onEscape();
	};

/** Only OpenAI is told that a sign-in is over (pi-sign-out.ts). */
const leftThere = (service: PiAgentProvider) =>
	signedIn(service) && service.id !== "openai"
		? " 서비스에 남은 권한은 그 서비스의 계정 설정에서 취소하세요."
		: "";

/** An API key for a service: its first one, the next one, or one in place of an account sign-in. */
export function ServiceKeyDialog({
	service,
	change,
	onClose,
	onDone,
}: ConnectionDialogProps & { service: PiAgentProvider }) {
	const desktop = canManageProviders();
	const cli = useCli();
	const field = useRef<HTMLInputElement>(null);
	const { busy, error, send, reread } = change;
	const name = serviceName(service);
	const account = signedIn(service);
	const hasKey = service.configured && service.auth_source === "stored";
	const verb = !service.configured ? "연결" : "저장";
	const page = keyPage(service);
	const submit = () => {
		const api_key = field.current?.value.trim() ?? "";
		if (busy || !api_key) return;
		send(
			{ id: service.id, doing: "저장 중…" },
			() => saveProvider({ id: service.id, api_key }),
			onDone,
		);
		// the value leaves the page whether or not the daemon takes it
		if (field.current) field.current.value = "";
	};
	return (
		<SettingDialog
			title={
				!service.configured
					? `${name} 연결`
					: `${name} API 키 ${hasKey && !account ? "바꾸기" : "넣기"}`
			}
			description={`${account ? "지금 로그인한 연결이 지워지고 이 키로 바뀝니다. " : ""}키는 이 Mac의 Pi 설정에 저장하고 다시 보여 주지 않습니다.${
				service.customized === "address"
					? " 대화할 때 키를 Pi 설정에서 바꾼 주소로 보냅니다."
					: service.built_in
						? ` ${keyCost(service)}`
						: ""
			}${leftThere(service)}`}
			onClose={onClose}
			data-testid="model-key-dialog"
			footer={
				<>
					<Button onClick={onClose}>{closeLabel(busy)}</Button>
					{desktop ? (
						<Button
							variant="primary"
							disabled={busy}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={submit}
							data-testid="model-key-save"
						>
							{busy ? change.about.doing : verb}
						</Button>
					) : (
						<Button
							disabled={busy}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={() =>
								reread(
									service.id,
									(list) =>
										list.some(
											(p) =>
												p.id === service.id &&
												p.configured &&
												!signedIn(p) &&
												!fromEnvironment(p),
										),
									onDone,
								)
							}
							data-testid="model-reread"
						>
							다시 읽기
						</Button>
					)}
				</>
			}
		>
			{desktop ? (
				<SecretField
					name={{ "aria-label": `${name} API 키` }}
					field={field}
					placeholder="키를 붙여 넣으세요"
					autoFocus
					onEnter={submit}
					onEscape={onClose}
					data-testid="model-key-input"
				/>
			) : (
				<TerminalCommand
					help="브라우저 탭에서는 키를 저장할 수 없습니다. 키를 복사한 뒤 터미널에서 실행하세요. 값은 표준 입력으로만 읽고 화면, 명령 줄, 기록에 남지 않습니다."
					command={`printf '{"api_key":"%s"}' "$(pbpaste)" | ${cli.command(`agent providers register ${service.id} --params -`)}`}
					autoFocus
					data-testid="model-key-command"
				/>
			)}
			<Failure>{error}</Failure>
			{page ? (
				<div className="key-about">
					<a href={page} target="_blank" rel="noreferrer">
						키 발급 페이지
					</a>
				</div>
			) : null}
		</SettingDialog>
	);
}

/** A server of the person's own: its address, and a name for the row. The daemon asks it for its models. */
export function ServerDialog({
	preset,
	providers,
	change,
	onClose,
	onDone,
}: Omit<ConnectionDialogProps, "onDone"> & {
	preset?: LocalServer | undefined;
	providers: readonly PiAgentProvider[];
	/** `id`: the server's, a new one or the one that was there at this address. */
	onDone(made: ConnectionChange, id: string): void;
}) {
	const desktop = canManageProviders();
	const cli = useCli();
	const [name, setName] = useState(preset?.name ?? "");
	const [typed, setTyped] = useState(preset?.address ?? "");
	const key = useRef<HTMLInputElement>(null);
	const address = serverAddress(typed);
	const shown = name.trim() || (address ? new URL(address).host : "");
	const id = address ? serverId(shown, address, providers) : undefined;
	const { busy, error, setError, send, reread } = change;
	// a server that is there already keeps the address it has: the same one can be typed in more ways
	const known = providers.some((p) => p.id === id);
	const body = {
		name: shown,
		...(known ? {} : { base_url: address }),
		discover_models: true,
	};
	const submit = () => {
		if (busy) return;
		if (!address || !id) {
			setError("주소를 확인하세요. 예: http://127.0.0.1:11434");
			return;
		}
		const api_key = key.current?.value.trim() ?? "";
		send(
			{ id, doing: "모델 찾는 중…" },
			() => saveProvider({ id, ...body, ...(api_key && { api_key }) }),
			(made) => onDone(made, id),
		);
		if (key.current) key.current.value = "";
	};
	const keys = fieldKeys(submit, onClose);
	return (
		<SettingDialog
			title={preset ? `${preset.name} 연결` : "모델 서버 연결"}
			description={`${preset ? `${preset.name}가 켜져 있어야 합니다. ` : "OpenAI 호환 주소를 쓰는 서버를 연결합니다. "}서버에 있는 모델을 찾아 함께 등록합니다.`}
			onClose={onClose}
			data-testid="model-server-dialog"
			footer={
				<>
					<Button onClick={onClose}>{closeLabel(busy)}</Button>
					{desktop ? (
						<Button
							variant="primary"
							disabled={busy}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={submit}
							data-testid="model-server-save"
						>
							{busy ? change.about.doing : "연결"}
						</Button>
					) : (
						<Button
							disabled={busy || !id}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={() => {
								if (id)
									reread(
										id,
										(list) => list.some((p) => p.id === id),
										(made) => onDone(made, id),
									);
							}}
							data-testid="model-reread"
						>
							다시 읽기
						</Button>
					)}
				</>
			}
		>
			<div className={s.fields}>
				<Field label="주소">
					{(id) => (
						<input
							{...id}
							className="field-input"
							value={typed}
							onChange={(e) => setTyped(e.target.value)}
							onKeyDown={keys}
							placeholder="http://127.0.0.1:8000"
							inputMode="url"
							spellCheck={false}
							autoComplete="off"
							data-autofocus
							data-testid="model-server-address"
						/>
					)}
				</Field>
				<Field label="이름">
					{(id) => (
						<input
							{...id}
							className="field-input"
							value={name}
							onChange={(e) => setName(e.target.value)}
							onKeyDown={keys}
							placeholder={shown || "비우면 주소로 씁니다"}
							spellCheck={false}
							autoComplete="off"
							data-testid="model-server-name"
						/>
					)}
				</Field>
				{desktop ? (
					<Field label="API 키">
						{(name) => (
							<SecretField
								name={name}
								field={key}
								placeholder="서버가 요구할 때만"
								onEnter={submit}
								onEscape={onClose}
								data-testid="model-server-key"
							/>
						)}
					</Field>
				) : null}
			</div>
			{desktop || !id ? null : (
				<TerminalCommand
					help="브라우저 탭에서는 서버를 등록할 수 없습니다. 터미널에서 실행하세요. 서버에 키가 필요하면 등록한 뒤 그 줄의 메뉴에서 넣습니다."
					command={cli.command(
						`agent providers register ${id} --params ${shellJson(body)}`,
					)}
					data-testid="model-server-command"
				/>
			)}
			<Failure>{error}</Failure>
		</SettingDialog>
	);
}

function Field({
	label,
	children,
}: {
	label: string;
	/** The field, with the `id` its label points at. */
	children(id: { id: string }): ReactNode;
}) {
	const id = useId();
	return (
		<>
			<label htmlFor={id}>{label}</label>
			{children({ id })}
		</>
	);
}

/**
 * What the subscription gives, then the wait for the browser. The daemon waits, for ChatGPT on the port the Codex CLI and
 * Pi sign in with too: whatever takes this dialog away gives the sign-in up, and one that a lost page left waiting goes on
 * here. A code the person has to type is on a page the daemon opens; this one never has it (#2794).
 */
export function SignInDialog({
	service,
	onClose,
	onConnected,
}: {
	service: PiAgentProvider;
	onClose(): void;
	/** The credential is stored; the services have to be read again. */
	onConnected(): void;
}) {
	/** The sign-in this dialog waits for. */
	const [attempt, setAttempt] = useState<PiAgentSignIn>();
	const { busy: starting, error, setError, run } = useWork();
	const connected = useRef(onConnected);
	connected.current = onConnected;
	/** What the daemon does for this dialog now: it has no ID while it starts. */
	const held = useRef<{ id?: string | undefined }>(undefined);
	const start = () => {
		if (starting) return;
		held.current = {};
		void run(async () => {
			setAttempt(undefined);
			try {
				const { sign_in } = await daemon.startAgentSignIn(service.id);
				held.current = { id: sign_in?.id };
				setAttempt(sign_in ?? undefined);
			} catch (e) {
				held.current = undefined;
				throw e;
			}
		});
	};
	useEffect(
		() =>
			whileLive(
				daemon.agentSignIn(),
				({ sign_in }) => {
					if (held.current || sign_in?.status !== "waiting") return;
					// one that a terminal started is the terminal's to wait for, until 계속하기 opens it here too
					if (sign_in.provider !== service.id || !sign_in.opened) return;
					held.current = { id: sign_in.id };
					setAttempt(sign_in);
				},
				() => {},
			),
		[service.id],
	);
	useEffect(
		() => () => {
			const left = held.current;
			if (!left) return;
			void daemon.cancelAgentSignIn().then(
				({ sign_in }) => {
					// it may have been finished in the browser a moment before
					if (sign_in?.id === left.id && sign_in?.status === "connected")
						connected.current();
				},
				() => {},
			);
		},
		[],
	);
	const waitsFor = attempt?.id;
	useEffect(() => {
		if (!waitsFor) return;
		let timer: ReturnType<typeof setTimeout>;
		let live = true;
		const ask = async () => {
			// no answer this time (the daemon restarts, the network drops) says nothing about the sign-in: ask again
			const answer = await daemon.agentSignIn().catch(() => undefined);
			if (!live) return;
			const now = answer?.sign_in;
			if (!answer || (now?.id === waitsFor && now.status === "waiting")) {
				timer = setTimeout(() => void ask(), 1000);
				return;
			}
			held.current = undefined;
			if (now?.id === waitsFor && now.status === "connected") {
				connected.current();
				return;
			}
			setAttempt(undefined);
			setError(
				(now?.id === waitsFor && now.error?.message) ||
					"이 로그인은 끝났습니다. 다시 시도하세요.",
			);
		};
		timer = setTimeout(() => void ask(), 1000);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [waitsFor, setError]);
	const own = subscription(service);
	if (!own) return null;
	const again = signedIn(service);
	const replaces =
		service.configured && !again && service.auth_source === "stored";
	return (
		<SettingDialog
			title={`${own.name} ${again ? "다시 로그인" : "연결"}`}
			description={`${own.about} AI 작업실이 쓴 만큼 구독 사용량이 줄어듭니다.${
				replaces
					? ` 저장된 ${serviceName(service)} API 키는 이 로그인으로 바뀝니다.`
					: ""
			}`}
			onClose={onClose}
			data-testid="model-sign-in-dialog"
			footer={
				<>
					<Button onClick={onClose}>취소</Button>
					<Button
						variant={attempt ? "default" : "primary"}
						disabled={starting}
						focusableWhenDisabled
						icon={working(starting)}
						onClick={start}
						data-autofocus
						data-testid="model-sign-in-start"
					>
						{starting
							? "브라우저 여는 중…"
							: attempt
								? "브라우저 다시 열기"
								: own.start}
					</Button>
				</>
			}
		>
			{attempt ? (
				<p
					className={s.waiting}
					role="status"
					data-testid="model-sign-in-waiting"
				>
					<LoaderIcon spinning />
					{attempt.needs_code
						? "브라우저에 뜬 코드를 복사해 다음 화면에 붙여 넣고 허용하면 바로 연결됩니다."
						: "브라우저에서 로그인을 마치면 바로 연결됩니다."}
				</p>
			) : null}
			<Failure>{error}</Failure>
		</SettingDialog>
	);
}

/** Why Claude's plan is not signed in to here, and the two ways to use Claude: for a build that runs no Claude Code. */
export function ClaudeDialog({
	onClose,
	onKey,
}: {
	onClose(): void;
	onKey(): void;
}) {
	return (
		<SettingDialog
			title="Claude 쓰기"
			description="Anthropic은 다른 앱이 Claude 구독 로그인을 받는 것을 허용하지 않습니다. 구독으로 쓰려면 Claude Code에 Fishcut을 연결해 영상을 맡기세요. AI 작업실에서 쓰려면 Anthropic API 키가 필요합니다."
			onClose={onClose}
			data-testid="model-claude-dialog"
			footer={
				<>
					<Button onClick={onClose}>닫기</Button>
					<Button onClick={onKey} data-testid="model-claude-key">
						API 키 넣기
					</Button>
					<Button
						variant="primary"
						data-autofocus
						onClick={() => {
							onClose();
							openSettings("agents");
						}}
						data-testid="model-claude-agents"
					>
						Claude Code에 연결
					</Button>
				</>
			}
		/>
	);
}

/** A browser tab's way to look for a server's models again; the app does it without asking. */
export function LookAgainDialog({
	service,
	change,
	onClose,
	onDone,
}: ConnectionDialogProps & { service: PiAgentProvider }) {
	const cli = useCli();
	const { busy, error, reread } = change;
	return (
		<SettingDialog
			title={`${serviceName(service)} 모델 다시 찾기`}
			onClose={onClose}
			data-testid="model-look-again-dialog"
			footer={
				<>
					<Button onClick={onClose}>닫기</Button>
					<Button
						disabled={busy}
						focusableWhenDisabled
						icon={working(busy)}
						onClick={() => reread(service.id, () => true, onDone)}
						data-testid="model-reread"
					>
						다시 읽기
					</Button>
				</>
			}
		>
			<TerminalCommand
				help="브라우저 탭에서는 모델 목록을 바꿀 수 없습니다. 터미널에서 실행하세요."
				command={cli.command(
					`agent providers register ${service.id} --params ${shellJson({ discover_models: true })}`,
				)}
				autoFocus
				data-testid="model-look-again-command"
			/>
			<Failure>{error}</Failure>
		</SettingDialog>
	);
}

/** What goes away with a connection, and who else used it: Pi's own programs read the same files. */
function leavingText(service: PiAgentProvider): string {
	if (service.id === CLAUDE_CODE)
		return "AI 작업실에서 Claude를 더 쓰지 않습니다. Claude Code의 로그인은 그대로 둡니다.";
	const shared = `${
		service.customized ? " 이 서비스에 따로 적어 둔 Pi 설정도 지웁니다." : ""
	} Pi도 같은 연결을 쓰므로 Pi에서도 끊깁니다.`;
	if (!service.built_in)
		return `등록한 주소, 모델 목록, 키를 지웁니다. 서버와 그 안의 모델은 그대로입니다.${shared}`;
	if (!signedIn(service))
		return `저장한 API 키를 지웁니다. 다시 쓰려면 키를 다시 넣어야 합니다.${shared}`;
	if (!subscription(service))
		return `Pi에서 로그인한 계정을 이 Mac에서 지웁니다. 다시 쓰려면 Pi에서 로그인해야 합니다.${leftThere(service)}${shared}`;
	return service.id === "openai"
		? `이 Mac에 저장한 로그인을 지우고 OpenAI에도 끝났다고 알립니다.${shared}`
		: `이 Mac에 저장한 로그인을 지웁니다.${leftThere(service)}${shared}`;
}

export function LeaveServiceDialog({
	service,
	change,
	onClose,
	onDone,
}: ConnectionDialogProps & { service: PiAgentProvider }) {
	const desktop = canManageProviders();
	const cli = useCli();
	const { busy, error, send, reread } = change;
	return (
		<SettingDialog
			title={`${rowName(service)} 연결 해제`}
			description={leavingText(service)}
			onClose={onClose}
			data-testid="model-leave-dialog"
			footer={
				<>
					<Button data-autofocus onClick={onClose}>
						{closeLabel(busy)}
					</Button>
					{desktop ? (
						<Button
							className="setting-danger"
							disabled={busy}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={() =>
								send(
									{ id: service.id, doing: "해제 중…" },
									() => removeProvider(service.id),
									onDone,
								)
							}
							data-testid="model-leave"
						>
							{busy ? change.about.doing : "연결 해제"}
						</Button>
					) : (
						<Button
							disabled={busy}
							focusableWhenDisabled
							icon={working(busy)}
							onClick={() =>
								reread(
									service.id,
									(list) =>
										!list.some((p) => p.id === service.id && canLeave(p)),
									onDone,
								)
							}
							data-testid="model-reread"
						>
							다시 읽기
						</Button>
					)}
				</>
			}
		>
			{desktop ? null : (
				<TerminalCommand
					help="브라우저 탭에서는 해제할 수 없습니다. 터미널에서 실행하세요."
					command={cli.command(`agent providers remove ${service.id}`)}
					data-testid="model-leave-command"
				/>
			)}
			<Failure>{error}</Failure>
		</SettingDialog>
	);
}
