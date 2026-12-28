// The 게시 section of the settings dialog (glossary 게시, 연결, 게시 채널, #1126): one row per service (YouTube, Instagram,
// TikTok) with its connected accounts and the actions right there, then the publish records, then a closed 고급 설정 for
// people who connect through their own app (내 앱 클라이언트).
//   - 연결: the daemon opens the service's consent in the person's browser; the page never sees the address, a token or a
//     secret (#947 row 58). The same flow as the editor's 게시 panel (widgets/publish `useConnection`). The built-in app
//     client (glossary 내장 앱 클라이언트) needs nothing from the person, so the normal view says nothing about it.
//   - 연결 해제: the daemon takes a disconnect on its Unix socket only (nothing on the port proves a person asked). The
//     desktop app asks its main process, which runs the bundled CLI's `publish disconnect` (like the API keys); a plain
//     browser tab shows that command. Both say what a disconnect keeps and for how long (glossary 보존: the channel's
//     records, metrics and channel analysis stay under its account for `PRESERVE_DAYS` days and attach again when the same
//     account is connected, #1769).
//   - 고급 설정: which app client a new connection uses, the CLI command that sets your own, and the app secrets (the keys
//     only a sign-in checks, moved here from the API 키 section).

import { exposureItems } from "@fishcut/core/publishing/exposure-check";
import { useCallback, useEffect, useState } from "react";
import {
	ChannelVoiceLine,
	useVoicePresets,
	type VoicePresetsState,
} from "@/features/channel-voice";
import {
	type CliHint,
	daemon,
	type ModelSummary,
	useCli,
	useLoadModels,
	type VideoChannel,
} from "@/shared/api";
import {
	canDisconnect,
	copyText,
	disconnectChannel,
	errorMessage,
	serviceName,
} from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { Button, ServiceTile, YoutubeTerms } from "@/shared/ui";
import {
	ConnectionStatus,
	PreserveNote,
	PublishFailureText,
	publishStatus,
	useConnection,
	useConnectionOptions,
} from "@/widgets/publish";
import { isServiceKey } from "./ApiKeysSection.tsx";
import { KeyDialog, KeyList, KeysError, useKeys } from "./KeyList.tsx";
import { SettingCard, SettingRow } from "./SettingRow.tsx";
import {
	TikTokBusinessSettings,
	useBusinessStatus,
} from "./TikTokBusinessSettings.tsx";

type State = Awaited<ReturnType<typeof daemon.publishing>>;
type AppRow = State["apps"][number];
type ChannelRow = State["channels"][number];

const PLATFORMS = ["youtube", "instagram", "tiktok"] as const;

/** A person knows a connected account by its title on the service. */
const accountName = (c: ChannelRow) => c.account?.title ?? c.name;

/** What the 기본 목소리 of a channel is set with (#2290). */
interface Voices {
	channels: readonly VideoChannel[];
	presets: VoicePresetsState;
	models: readonly ModelSummary[] | null;
}

/** The advanced setting's command per platform: the own app's ids (the secret is the app secret row below). */
const OWN_APP_COMMAND: Record<string, string> = {
	youtube: "publish app import-google --file <Google 클라이언트 JSON>",
	instagram:
		'publish app set instagram --params \'{"appId":"...","configId":"..."}\'',
	tiktok: 'publish app set tiktok --params \'{"clientKey":"..."}\'',
};

function appDescription(a: AppRow): string {
	if (a.source === "own")
		return a.builtIn
			? "내 앱 클라이언트로 연결합니다. 지우면 내장 앱 클라이언트로 돌아갑니다"
			: "내 앱 클라이언트로 연결합니다";
	if (a.source === "built-in")
		return a.relay
			? "Fishcut 내장 앱 클라이언트로 연결합니다. 앱 비밀은 Fishcut 인증 중계 서버에만 있고, 그 서버는 토큰을 저장하지 않습니다"
			: "Fishcut 내장 앱 클라이언트로 연결합니다";
	const missing = [
		...a.settings.filter((s) => !s.present).map((s) => s.name),
		...(a.secret.present || a.platform === "youtube" ? [] : [a.secret.name]),
	];
	return a.platform === "youtube"
		? `이 빌드에는 내장 앱 클라이언트가 없습니다. 내 앱 클라이언트를 지정하세요(없음: ${missing.join(", ")})`
		: `인증 중계 서버를 끈 상태(FISHCUT_AUTH_RELAY_URL=off)입니다. 내 앱 클라이언트를 지정하세요(없음: ${missing.join(", ")})`;
}

const SOURCE_LABEL = { "built-in": "내장", own: "내 앱" } as const;

/** How many publish records show before 모두 보기. */
const RECORDS_SHOWN = 5;

const disconnectCommand = (cli: CliHint, id: string) =>
	cli.command(`publish disconnect ${id}`);

/**
 * What the settings show of a TikTok channel's own words about itself (glossary 채널 설명, 인증 배지, 프로필 링크, #1871):
 * view only. The text of the reason comes from here, not from the stored English one, so an older state file reads the
 * same. The link is the service's `profile_web_link`; it is shown only when it is an `https:` address.
 */
export interface TiktokProfileView {
	/** The bio as TikTok gave it, or null. */
	bio: string | null;
	/** Said instead of the bio when there is none. */
	note: string | null;
	verified: boolean;
	link: string | null;
}

export function tiktokProfileView(
	profile: ChannelRow["profile"],
): TiktokProfileView {
	if (!profile)
		return {
			bio: null,
			note: "채널 설명을 아직 읽지 않았습니다. 같은 계정을 다시 연결하면 읽습니다",
			verified: false,
			link: null,
		};
	let link: string | null = null;
	try {
		if (profile.link && new URL(profile.link).protocol === "https:")
			link = profile.link;
	} catch {
		// not an address: no link is shown
		link = null;
	}
	return {
		bio: profile.description,
		note:
			profile.description !== null
				? null
				: profile.unavailable
					? "TikTok에서 채널 설명, 인증 배지, 프로필 링크를 읽지 못했습니다. 프로필 권한(user.info.profile)을 허용하고 같은 계정을 다시 연결하면 읽습니다"
					: "TikTok 계정에 채널 설명이 없습니다",
		verified: profile.verified === true,
		link,
	};
}

/**
 * The exposure check of one channel (glossary 노출 점검, #2203): where the service's own settings are, and the day the person
 * says they looked. Fishcut cannot read them, so the line says when it was looked at, never that a setting is on.
 */
function ExposureCheck({
	c,
	onChanged,
}: {
	c: ChannelRow;
	onChanged: () => void;
}) {
	const { busy, error, run } = useWork();
	const items = exposureItems(c.platform);
	if (items.length === 0) return null;
	const id = `publishing-channel-${c.id}-exposure`;
	const check = () =>
		run(async () => {
			await daemon.checkExposure(c.id);
			onChanged();
		});
	return (
		<details className="channel-exposure" data-testid={id}>
			<summary>
				노출 점검{" "}
				<span className="dim" data-testid={`${id}-date`}>
					{c.exposureCheckedAt
						? `${new Date(c.exposureCheckedAt).toLocaleDateString("ko-KR")}에 확인함`
						: "확인한 적 없음"}
				</span>
			</summary>
			<p className="exposure-note dim">
				게시물의 노출이나 공유를 막는 계정 설정이 없는지 봅니다. Fishcut은 이
				설정을 읽을 수 없으니 {serviceName(c.platform)} 앱에서 이 계정으로 열어
				켜져 있는지 확인하세요.
			</p>
			<ul className="exposure-items">
				{items.map((item) => (
					<li key={item.id} className="exposure-item">
						<span>{item.label}</span>
						<small className="dim">
							{item.path.join(" > ")}: {item.settings.join(", ")}
						</small>
					</li>
				))}
			</ul>
			<Button
				disabled={busy}
				onClick={() => void check()}
				data-testid={`${id}-done`}
			>
				{c.exposureCheckedAt ? "다시 확인함" : "확인함"}
			</Button>
			{error ? (
				<small className="reference-error" role="alert">
					{error}
				</small>
			) : null}
		</details>
	);
}

function ChannelLine({
	c,
	voices,
	onReconnect,
	onChanged,
	hasInsights,
}: {
	c: ChannelRow;
	voices: Voices;
	onReconnect: () => void;
	onChanged: () => void;
	hasInsights: boolean;
}) {
	const desktop = canDisconnect();
	const cli = useCli();
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const id = `publishing-channel-${c.id}`;
	const account = accountName(c);
	const voiced = voices.channels.find((v) => v.id === c.id);
	const tiktok = c.platform === "tiktok" ? tiktokProfileView(c.profile) : null;
	const disconnect = async () => {
		setBusy(true);
		setError(null);
		const answer = await disconnectChannel(c.id);
		setBusy(false);
		if (!answer.ok) {
			setError(answer.error ?? "연결을 해제하지 못했습니다");
			return;
		}
		setAsking(false);
		onChanged();
	};
	return (
		<li className="channel-line" data-testid={id} data-connected={c.connected}>
			<div className="channel-line-head">
				<div className="channel-who">
					<span className="channel-account">{account}</span>
					{account !== c.name ? (
						<span className="channel-name">{c.name}</span>
					) : null}
					<span
						className="key-badge"
						data-state={c.connected ? "connected" : "registered"}
					>
						{c.connected ? "연결됨" : "다시 연결 필요"}
					</span>
					{tiktok?.verified ? (
						<span
							className="key-badge"
							data-state="connected"
							title="TikTok이 인증한 계정입니다"
							data-testid={`${id}-verified`}
						>
							인증 배지
						</span>
					) : null}
				</div>
				<div className="key-actions">
					{c.connected ? null : (
						<Button onClick={onReconnect} data-testid={`${id}-reconnect`}>
							다시 연결
						</Button>
					)}
					{hasInsights ? (
						<span className="dim" data-testid={`${id}-business-required`}>
							아래 TikTok Business에서 이 계정의 영상 분석 연결을 먼저
							해제하세요.
						</span>
					) : asking && desktop ? (
						<>
							<span className="dim">연결을 해제할까요?</span>
							<Button
								variant="primary"
								disabled={busy}
								onClick={() => void disconnect()}
								data-testid={`${id}-disconnect-confirm`}
							>
								해제
							</Button>
							<Button disabled={busy} onClick={() => setAsking(false)}>
								취소
							</Button>
						</>
					) : (
						<Button
							variant="ghost"
							onClick={() => setAsking((a) => !a)}
							data-testid={`${id}-disconnect`}
						>
							연결 해제
						</Button>
					)}
				</div>
			</div>
			{tiktok ? (
				<div className="channel-profile" data-testid={`${id}-profile`}>
					<p
						className={tiktok.bio === null ? "dim" : "channel-bio"}
						data-testid={`${id}-bio`}
					>
						{tiktok.bio === null ? tiktok.note : tiktok.bio}
					</p>
					{tiktok.link ? (
						<a
							href={tiktok.link}
							target="_blank"
							rel="noopener noreferrer"
							data-testid={`${id}-link`}
						>
							TikTok 프로필 열기
						</a>
					) : null}
				</div>
			) : null}
			{voiced ? (
				<ChannelVoiceLine {...voices} channel={voiced} onChanged={onChanged} />
			) : null}
			<ExposureCheck c={c} onChanged={onChanged} />
			{asking && !hasInsights ? (
				<PreserveNote
					platform={c.platform}
					hasAccount={Boolean(c.account?.id)}
					testId={`${id}-preserve-note`}
				/>
			) : null}
			{asking && !hasInsights && !desktop ? (
				<div className="key-command" data-testid={`${id}-command-box`}>
					<p className="dim">
						{cli.withMenuNote(
							"브라우저 탭에서는 연결을 해제할 수 없습니다. 터미널에서 실행하세요. 서비스 쪽 허용을 끝내고 이 컴퓨터의 토큰을 지웁니다.",
						)}
					</p>
					<code data-testid={`${id}-command`}>
						{disconnectCommand(cli, c.id)}
					</code>
					<Button onClick={() => void copyText(disconnectCommand(cli, c.id))}>
						복사
					</Button>
					<Button onClick={onChanged} data-testid={`${id}-refresh`}>
						다시 읽기
					</Button>
				</div>
			) : null}
			{error ? (
				<small className="reference-error" role="alert">
					{error}
				</small>
			) : null}
		</li>
	);
}

function PlatformRow({
	platform,
	app,
	channels,
	voices,
	onChanged,
	insights,
}: {
	platform: string;
	app: AppRow | undefined;
	channels: ChannelRow[];
	voices: Voices;
	onChanged: () => void;
	insights: ReadonlySet<string>;
}) {
	const flow = useConnection(onChanged);
	const { optionsFor, checkboxes } = useConnectionOptions(platform);
	const ready = app?.configured ?? false;
	const connected = channels.some((c) => c.connected);
	// a finished connection shows as the account line above; only a sign-in on the way or a failure says more
	const showStatus =
		flow.error !== null ||
		(flow.connection !== null && flow.connection.status !== "connected");
	return (
		<div
			className="platform-row"
			data-testid={`publishing-platform-${platform}`}
			data-connected={connected}
		>
			<SettingRow
				icon={<ServiceTile platform={platform} />}
				name={serviceName(platform)}
				description={
					channels.length > 0
						? `계정 ${channels.length}개`
						: ready
							? "연결 안 됨"
							: "고급 설정에서 내 앱 클라이언트를 지정해야 연결할 수 있습니다"
				}
			>
				<Button
					disabled={!ready}
					onClick={() => void flow.start(platform, optionsFor(platform))}
					data-testid={`publish-connect-${platform}`}
				>
					{channels.length > 0 ? "계정 추가" : "연결"}
				</Button>
			</SettingRow>
			{platform === "youtube" ? (
				<YoutubeTerms kind="connect" data-testid="publishing-youtube-terms" />
			) : null}
			{channels.length > 0 ? (
				<ul className="channel-lines">
					{channels.map((c) => (
						<ChannelLine
							key={c.id}
							c={c}
							voices={voices}
							hasInsights={platform === "tiktok" && insights.has(c.id)}
							onReconnect={() =>
								void flow.start(platform, optionsFor(platform))
							}
							onChanged={onChanged}
						/>
					))}
				</ul>
			) : null}
			{ready && checkboxes}
			{showStatus ? (
				<div className="platform-status">
					<ConnectionStatus flow={flow} />
				</div>
			) : null}
		</div>
	);
}

export function PublishingSection() {
	const cli = useCli();
	const [state, setState] = useState<State | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [allRecords, setAllRecords] = useState(false);
	const keys = useKeys();
	const business = useBusinessStatus(state?.channels);
	const insights = new Set(
		business.status?.accounts
			.filter((a) => a.connected)
			.map((a) => a.channel_id),
	);
	const load = useCallback(() => {
		daemon.publishing().then(
			(s) => {
				setState(s);
				setError(null);
			},
			(e) => setError(errorMessage(e)),
		);
	}, []);
	useEffect(load, [load]);
	const [models, setModels] = useState<ModelSummary[] | null>(null);
	useLoadModels("text_to_speech", setModels);
	const voices: Voices = {
		channels: (state?.channels ?? []).map((c) => ({
			id: c.id,
			platform: c.platform,
			name: accountName(c),
			voice_preset: c.defaults?.voicePreset ?? null,
		})),
		presets: useVoicePresets(),
		models,
	};
	const records = state
		? allRecords
			? state.records
			: state.records.slice(0, RECORDS_SHOWN)
		: [];
	return (
		<div data-testid="publishing">
			{error ? (
				<p className="warn" role="alert">
					게시 상태를 읽지 못했습니다: {error}
				</p>
			) : null}
			{state ? (
				<>
					<SettingCard title="채널">
						{PLATFORMS.map((p) => (
							<PlatformRow
								key={p}
								platform={p}
								app={state.apps.find((a) => a.platform === p)}
								channels={state.channels.filter((c) => c.platform === p)}
								voices={voices}
								insights={insights}
								onChanged={load}
							/>
						))}
					</SettingCard>
					<TikTokBusinessSettings
						channels={state.channels}
						business={business}
					/>
					<SettingCard title="게시 기록">
						{state.records.length === 0 ? (
							<SettingRow name="게시 기록이 없습니다" />
						) : (
							records.map((r) => (
								<SettingRow
									key={r.id}
									data-testid={`publishing-record-${r.id}`}
									data-status={r.status}
									name={r.title || r.id}
									description={
										<>
											{`${serviceName(r.platform)}, ${publishStatus(r.status)}${r.publishAt ? ` / 예약 공개 ${new Date(r.publishAt).toLocaleString("ko-KR")}` : ""}`}
											{r.error && <PublishFailureText error={r.error} />}
											{r.warning && <PublishFailureText error={r.warning} />}
										</>
									}
								>
									{r.url ? (
										<a href={r.url} target="_blank" rel="noreferrer">
											열기
										</a>
									) : null}
								</SettingRow>
							))
						)}
						{state.records.length > RECORDS_SHOWN ? (
							<div className="setting-row setting-more">
								<Button
									variant="ghost"
									onClick={() => setAllRecords((a) => !a)}
									data-testid="publishing-records-all"
								>
									{allRecords
										? "최근 것만 보기"
										: `모두 보기 (${state.records.length})`}
								</Button>
							</div>
						) : null}
					</SettingCard>
					<details
						className="setting-advanced"
						data-testid="publishing-advanced"
					>
						<summary>고급 설정: 내 앱 클라이언트</summary>
						<p className="dim setting-note">
							직접 등록한 앱으로 연결할 때만 씁니다. 내 앱 클라이언트가 있으면
							새 연결은 그것을 쓰고, 앱 클라이언트를 바꾸면 채널을 다시
							연결합니다.
						</p>
						<SettingCard title="앱 클라이언트">
							{state.apps.map((a) => (
								<SettingRow
									key={a.platform}
									data-testid={`publishing-app-${a.platform}`}
									data-configured={a.configured}
									data-source={a.source ?? "none"}
									name={serviceName(a.platform)}
									description={appDescription(a)}
								>
									{a.source ? SOURCE_LABEL[a.source] : "없음"}
								</SettingRow>
							))}
						</SettingCard>
						<SettingCard title="내 앱 클라이언트 지정">
							{state.apps.map((a) => (
								<SettingRow
									key={a.platform}
									stacked
									data-testid={`publishing-own-${a.platform}`}
									name={serviceName(a.platform)}
									description={cli.withMenuNote(
										`터미널에서 실행합니다. 지우기: ${cli.command(`publish app clear ${a.platform}`)}`,
									)}
								>
									<code data-testid={`publishing-own-${a.platform}-command`}>
										{cli.command(OWN_APP_COMMAND[a.platform] ?? "")}
									</code>
								</SettingRow>
							))}
						</SettingCard>
						<KeysError keys={keys} testId="publishing-keys-error" />
						<SettingCard title="앱 비밀">
							<KeyList keys={keys} only={(k) => !isServiceKey(k)} />
						</SettingCard>
						<KeyDialog keys={keys} />
					</details>
				</>
			) : null}
		</div>
	);
}
