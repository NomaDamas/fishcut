// Accounts read permission belongs to one publishing channel. Discovery uses an
// explicitly selected advertiser. Neither connection grants posting rights.
import type {
	TikTokBusinessMode,
	TikTokBusinessStatus,
} from "@fishcut/core/publishing";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	type BusinessConnection,
	DaemonError,
	daemon,
	useCli,
} from "@/shared/api";
import {
	canDisconnectTikTokBusiness,
	copyText,
	disconnectTikTokBusiness,
	publishNumbers,
} from "@/shared/lib";
import { tr } from "@/shared/lib/page-language.ts";
import { Button, LoaderIcon, type MenuEntry, RefreshIcon } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import { RowMenu, SettingCard, SettingRow } from "./SettingRow.tsx";
import s from "./TikTokBusinessSettings.module.css";

type Channels = Awaited<ReturnType<typeof daemon.publishing>>["channels"];
const unavailable = () =>
	tr(
		"연결 상태를 확인할 수 없습니다. 다시 읽어 주세요.",
		"Could not check the connection. Refresh its status.",
	);
const unknown = () =>
	tr(
		"결과를 확인할 수 없습니다. 다시 요청하기 전에 TikTok for Business와 이 기기의 연결 상태를 확인하세요.",
		"The result is unknown. Check TikTok for Business and refresh the local status before trying again.",
	);
const codeOf = (error: unknown) =>
	error instanceof DaemonError ? error.code : "";

// Never display the service's error body. It can contain credentials or OAuth parameters.
function connectionError(code?: string) {
	switch (code) {
		case "no_advertiser":
			return tr(
				"TikTok에서 허용된 광고주를 찾지 못했습니다. 인기 영상 검색에는 기존 광고 계정에 대한 접근 권한이 필요합니다. 게시 연결은 유지됩니다.",
				"TikTok returned no authorized advertiser. Trend searches require access to an existing ad account. Publishing is unchanged.",
			);
		case "business_request_rejected":
		case "not_configured":
			return tr(
				"TikTok Business 앱의 인증 설정을 운영자가 확인해야 합니다.",
				"The operator needs to check the TikTok Business app configuration.",
			);
		case "paused":
			return tr(
				"TikTok Business 연결이 일시 중지됐습니다.",
				"TikTok Business sign-in is paused.",
			);
		case "no_connection":
		case "login_timeout":
		case "expired":
		case "login_expired":
			return tr(
				"연결 시간이 지났습니다. TikTok에서 client_key 오류가 보였다면 운영자에게 앱 설정 확인을 요청하세요.",
				"The connection expired. If TikTok showed a client_key error, ask the operator to check the app configuration.",
			);
		case "scope_missing":
		case "refused":
		case "token_rejected":
		case "login_failed":
			return tr(
				"연결을 허용하지 않았거나 필요한 권한이 없습니다. TikTok에서 권한을 확인하세요.",
				"Access was denied or a required permission is missing. Check the grant in TikTok.",
			);
		case "identity_mismatch":
			return tr(
				"선택한 채널과 다른 계정입니다. 같은 계정으로 연결하세요.",
				"Connect the same account as the selected channel.",
			);
		case "rate_limited":
			return tr(
				"TikTok이 요청을 제한했습니다. 잠시 후 확인하세요.",
				"TikTok is limiting requests. Check again later.",
			);
		case "open_failed":
			return tr(
				"브라우저를 열지 못했습니다. 터미널에서 연결할 수 있습니다.",
				"Could not open your browser. You can connect from a terminal.",
			);
		case "action_uncertain":
			return unknown();
		case "busy":
			return tr(
				"이미 연결됐거나 연결이 진행 중입니다. 브라우저에서 확인 후 상태를 다시 읽으세요.",
				"Already connected or connecting. Check the browser, then refresh the status.",
			);
		default:
			return tr(
				"연결을 마치지 못했습니다. 계정과 연결 상태를 확인하세요.",
				"Could not finish connecting. Check the account and connection status.",
			);
	}
}

export function useBusinessStatus(channels?: Channels) {
	const [status, setStatus] = useState<TikTokBusinessStatus>();
	const [failed, setFailed] = useState(false);
	const sequence = useRef(0);
	const refresh = useCallback(async () => {
		const current = ++sequence.current;
		try {
			const result = await daemon.tikTokBusinessStatus();
			if (current !== sequence.current) return;
			setStatus(result);
			setFailed(false);
			return result;
		} catch {
			// the page says that the status could not be read and offers to read it again
			if (current === sequence.current) {
				setStatus(undefined);
				setFailed(true);
			}
		}
	}, []);
	useEffect(() => {
		if (channels) void refresh();
		return () => {
			sequence.current++;
		};
	}, [channels, refresh]);
	return { status, failed, refresh };
}

type BusinessState = ReturnType<typeof useBusinessStatus>;
const linked = (
	status: TikTokBusinessStatus,
	mode: TikTokBusinessMode,
	channel: string,
) =>
	mode === "accounts"
		? status.accounts.some((a) => a.channel_id === channel && a.connected)
		: status.discovery.connected;

/** `args` run in a terminal: the CLI arguments, spelled with the daemon's name for the CLI (#2351). */
function TerminalCommand({ args }: { args: string }) {
	const cli = useCli();
	const command = cli.command(args);
	return (
		<div className="key-command">
			{cli.menuNote ? <span className="dim">{cli.menuNote}</span> : null}
			<code>{command}</code>
			<Button onClick={() => void copyText(command)}>
				{tr("복사", "Copy")}
			</Button>
		</div>
	);
}

function BusinessGrant({
	mode,
	channels,
	status,
	refresh,
}: {
	mode: TikTokBusinessMode;
	channels: Channels;
	status: TikTokBusinessStatus;
	refresh: BusinessState["refresh"];
}) {
	const accounts = mode === "accounts";
	const id = `business-${mode}`;
	const [channel, setChannel] = useState("");
	const [advertiser, setAdvertiser] = useState("");
	const [pending, setPending] = useState<BusinessConnection>();
	const [confirmation, setConfirmation] = useState<"revoke" | "local">();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [helper, setHelper] = useState(false);
	const [message, setMessage] = useState("");
	const desktop = canDisconnectTikTokBusiness();
	const connected = linked(status, mode, channel);
	const count = status.accounts.filter((a) => a.connected).length;
	const summary = accounts && !channel;
	// A terminal disconnect may finish while the browser is displaying its command.
	useEffect(() => {
		if (!connected) setConfirmation(undefined);
	}, [connected]);
	const target = accounts ? channels.find((c) => c.id === channel) : undefined;
	const allowed = accounts ? !!target?.connected : true;
	const locked = busy || !!pending;
	const commandTarget = accounts ? `accounts ${channel}` : "discovery";
	const channelSafe =
		!accounts || /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(channel);
	const options = channels.filter(
		(c) =>
			c.platform === "tiktok" &&
			(c.connected || linked(status, "accounts", c.id)),
	);
	const orphaned = status.accounts.filter(
		(a) => a.connected && !options.some((c) => c.id === a.channel_id),
	);
	const connectedMark = tr(" (연결됨)", " (connected)");
	const clear = () => {
		setError("");
		setMessage("");
		setHelper(false);
		setConfirmation(undefined);
	};
	/** One request of this grant, with its buttons off; `failed` says what went wrong. */
	const ask = async (
		request: () => Promise<void>,
		failed: (reason: unknown) => void,
	) => {
		clear();
		setBusy(true);
		try {
			await request();
		} catch (e) {
			failed(e);
		} finally {
			setBusy(false);
		}
	};

	const update = useCallback(
		async (c: BusinessConnection) => {
			if (c.mode !== mode || (accounts && c.channel_id !== channel)) {
				setPending(undefined);
				setError(connectionError("identity_mismatch"));
				return;
			}
			if (c.status === "waiting" || c.status === "choose") {
				setPending(c);
				return;
			}
			if (c.status === "connected") {
				const fresh = await refresh();
				if (
					!fresh ||
					!linked(fresh, mode, channel) ||
					(!accounts && fresh.discovery.advertiser_id !== c.advertiser_id)
				) {
					setError(unknown());
				} else setMessage(tr("연결을 확인했습니다.", "Connection confirmed."));
			} else
				setError(`${connectionError(c.error?.code)}${publishNumbers(c.error)}`);
			setPending(undefined);
		},
		[accounts, mode, channel, refresh],
	);

	// Wait only on the returned ID. Each read finishes before another is scheduled.
	useEffect(() => {
		if (pending?.status !== "waiting") return;
		let active = true;
		const timer = setTimeout(async () => {
			try {
				const result = await daemon.tikTokBusinessConnection(pending.id);
				if (active) await update(result);
			} catch (e) {
				if (active) {
					setPending(undefined);
					setError(
						codeOf(e) === "no_connection"
							? connectionError("no_connection")
							: unknown(),
					);
				}
			}
		}, 1000);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [pending, update]);

	const start = async () => {
		if (locked || connected || !allowed || !status.available || !channelSafe)
			return;
		setAdvertiser("");
		await ask(
			async () =>
				update(
					await daemon.startTikTokBusiness(
						accounts ? { mode: "accounts", channel } : { mode: "discovery" },
					),
				),
			(e) => {
				setHelper(codeOf(e) === "open_failed");
				setError(`${connectionError(codeOf(e))}${publishNumbers(e)}`);
			},
		);
	};
	const choose = async () => {
		if (
			busy ||
			pending?.status !== "choose" ||
			!advertiser ||
			!pending.advertiser_ids?.includes(advertiser)
		)
			return;
		await ask(
			async () =>
				update(await daemon.chooseTikTokAdvertiser(pending.id, advertiser)),
			(e) => {
				setPending(undefined);
				setError(
					codeOf(e) === "no_connection"
						? connectionError("no_connection")
						: `${unknown()}${publishNumbers(e)}`,
				);
			},
		);
	};
	const disconnect = async () => {
		if (!confirmation || !connected || locked || !desktop || !channelSafe)
			return;
		const local = confirmation === "local";
		await ask(
			async () => {
				const answer = await disconnectTikTokBusiness(
					mode,
					accounts ? channel : undefined,
					local,
				);
				const fresh = await refresh();
				if (answer.code === "revoked_local_cleanup_failed")
					setError(
						tr(
							"TikTok에서 권한을 취소했습니다. 키체인을 잠금 해제하고 이 기기에서만 연결 정보를 지우세요.",
							"TikTok revoked access. Unlock Keychain and remove the credentials on this device only.",
						),
					);
				else if (!answer.ok || !fresh || linked(fresh, mode, channel))
					setError(unknown());
				else
					setMessage(
						local
							? tr(
									"이 기기에서 지웠습니다. TikTok for Business에서도 앱 권한을 직접 취소하세요.",
									"Removed on this device. Revoke the app in TikTok for Business as well.",
								)
							: tr("연결 해제를 확인했습니다.", "Disconnection confirmed."),
					);
			},
			(e) => setError(`${unknown()}${publishNumbers(e)}`),
		);
	};

	const none = accounts && !options.length && !orphaned.length;
	const menu: MenuEntry[] = [
		{
			kind: "item",
			id: "revoke",
			label: tr("권한 취소 및 연결 해제", "Revoke and disconnect"),
			disabled: !status.available,
		},
		{
			kind: "item",
			id: "local",
			label: tr("이 기기에서만 지우기", "Remove locally only"),
		},
	];
	return (
		<div data-testid={id}>
			<SettingRow
				name={
					<>
						{accounts
							? tr("계정 영상 분석", "Account video insights")
							: tr("인기 영상 검색", "Trending video search")}
						{(summary ? count > 0 : connected) ? (
							<span className="key-badge" data-state="connected">
								{summary
									? tr(`연결 ${count}개`, `${count} connected`)
									: tr("연결됨", "Connected")}
							</span>
						) : null}
					</>
				}
				description={
					accounts
						? tr(
								"게시 채널과 같은 계정으로 시청 시간, 완주율, 유입 경로를 읽습니다.",
								"Use the same TikTok account as the channel to read watch time, completion and traffic sources.",
							)
						: tr(
								"광고주 계정을 선택해 인기 해시태그와 영상 링크를 읽습니다. 광고를 만들거나 수정하지 않습니다.",
								"Choose an advertiser to read trending hashtags and video links. No ads are created or changed.",
							)
				}
			>
				{none ? (
					<span>
						{tr(
							"TikTok 채널을 먼저 연결하세요",
							"Connect a TikTok channel first",
						)}
					</span>
				) : null}
				{accounts && !none ? (
					<Select
						aria-label={tr("게시 채널", "Publishing channel")}
						className={s.pick}
						data-testid={`${id}-channel`}
						disabled={locked || !!confirmation}
						value={channel}
						onPick={(next) => {
							clear();
							setChannel(next);
						}}
						options={[
							["", tr("채널 선택", "Select channel")],
							...options.map(
								({ id, name, account }) =>
									[
										id,
										`${name}${account?.title && account.title !== name ? ` / ${account.title}` : ""}${linked(status, "accounts", id) ? connectedMark : ""}`,
									] as const,
							),
							...orphaned.map(
								(c) =>
									[c.channel_id, `${c.channel_id}${connectedMark}`] as const,
							),
						]}
					/>
				) : null}
				{!none && !connected && !pending && (
					<Button
						disabled={!status.available || !allowed || busy || !channelSafe}
						data-testid={`${id}-connect`}
						onClick={() => void start()}
					>
						{tr("연결", "Connect")}
					</Button>
				)}
				{connected && !confirmation && (
					<RowMenu
						label={tr("TikTok Business 연결", "TikTok Business connection")}
						disabled={locked || !channelSafe}
						data-testid={`${id}-menu`}
						entries={menu}
						onPick={(what) => {
							clear();
							setConfirmation(what === "local" ? "local" : "revoke");
						}}
					/>
				)}
			</SettingRow>
			<div className={s.body}>
				{!accounts && connected && (
					<span>
						{tr("광고주 ID", "Advertiser ID")} {status.discovery.advertiser_id}
					</span>
				)}
				{pending?.status === "waiting" && (
					<span role="status">
						{tr(
							"브라우저에서 TikTok for Business 권한을 확인하고 허용하세요. 이 창을 열어 두세요.",
							"Review the TikTok for Business permissions in your browser. Keep this window open.",
						)}
					</span>
				)}
				{pending?.status === "choose" && (
					<div className="key-actions">
						<Select
							aria-label={tr("광고주 ID", "Advertiser ID")}
							className={s.pick}
							data-testid={`${id}-advertiser`}
							value={advertiser}
							disabled={busy}
							onPick={setAdvertiser}
							options={[
								["", tr("광고주 선택", "Select advertiser")],
								...(pending.advertiser_ids?.map((v) => [v, v] as const) ?? []),
							]}
						/>
						<Button
							data-testid={`${id}-choose`}
							disabled={busy || !advertiser}
							onClick={() => void choose()}
						>
							{tr("이 광고주로 연결", "Connect advertiser")}
						</Button>
					</div>
				)}
				{confirmation && connected && (
					<>
						<span>
							{confirmation === "local"
								? tr(
										"이 기기의 연결 정보만 지웁니다. TikTok에는 권한이 남습니다. TikTok for Business의 앱 설정에서 Fishcut 권한을 직접 취소하세요.",
										"Only local credentials are removed. Revoke Fishcut separately in your TikTok for Business app settings.",
									)
								: tr(
										"선택한 TikTok Business 권한을 취소하고 이 기기의 연결 정보를 지울까요? 기존 TikTok 게시 연결은 유지됩니다.",
										"Revoke the selected TikTok Business grant and remove its local credentials? Your TikTok publishing connection will stay connected.",
									)}
						</span>
						{!desktop && (
							<>
								<span>
									{tr(
										"브라우저에서는 터미널에서 다음 명령을 실행한 뒤 연결 상태를 다시 읽으세요.",
										"In a browser, run the command in a terminal, then refresh the connection status.",
									)}
								</span>
								<TerminalCommand
									args={`publish tiktok-business disconnect ${commandTarget}${confirmation === "local" ? ` --params '{"local_only":true}'` : ""}`}
								/>
							</>
						)}
						<div className="key-actions">
							{desktop && (
								<Button
									data-testid={`${id}-confirm`}
									disabled={busy}
									onClick={() => void disconnect()}
								>
									{confirmation === "local"
										? tr("이 기기에서 지우기", "Remove locally")
										: tr("권한 취소", "Revoke access")}
								</Button>
							)}
							<Button
								data-testid={`${id}-cancel`}
								disabled={busy}
								onClick={clear}
							>
								{desktop ? tr("취소", "Cancel") : tr("닫기", "Close")}
							</Button>
						</div>
					</>
				)}
				{helper && channelSafe && (
					<TerminalCommand
						args={`publish tiktok-business connect ${commandTarget}`}
					/>
				)}
				{error && (
					<span className="reference-error" role="alert">
						{error}
					</span>
				)}
				{message && <span role="status">{message}</span>}
			</div>
		</div>
	);
}

export function TikTokBusinessSettings({
	channels,
	business,
}: {
	channels: Channels;
	business: BusinessState;
}) {
	const { status, failed, refresh } = business;
	return (
		<SettingCard
			title="TikTok Business"
			description={
				status && !status.available
					? tr(
							"이 기기에서는 TikTok Business 연결을 사용할 수 없습니다.",
							"TikTok Business connections are unavailable on this device.",
						)
					: tr(
							"두 권한은 TikTok 게시 연결과 별도로 관리합니다.",
							"Each grant is separate from the TikTok publishing connection.",
						)
			}
			action={
				<Button
					variant="ghost"
					icon={<RefreshIcon size={14} />}
					aria-label={tr("다시 읽기", "Refresh")}
					title={tr("다시 읽기", "Refresh")}
					disabled={!status && !failed}
					data-testid="business-refresh"
					onClick={() => void refresh()}
				/>
			}
			data-testid="business-settings"
		>
			{status ? (
				(["accounts", "discovery"] as const).map((mode) => (
					<BusinessGrant
						key={mode}
						mode={mode}
						channels={channels}
						status={status}
						refresh={refresh}
					/>
				))
			) : (
				<p className="setting-line" role="status">
					{failed ? (
						unavailable()
					) : (
						<>
							<LoaderIcon spinning inline />{" "}
							{tr("연결 확인 중", "Checking connections")}
						</>
					)}
				</p>
			)}
		</SettingCard>
	);
}
