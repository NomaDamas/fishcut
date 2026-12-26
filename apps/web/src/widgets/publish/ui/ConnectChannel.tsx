// Connecting a channel from the 게시 panel (glossary 연결). The page only starts the connection; the daemon opens the sign-in
// in the person's default browser and never hands the page its address (#947 row 58: the address carries the sign-in's
// state, and a replayed window cookie must not get it, apps/server/src/publishing/publishing.ts). The sign-in is a person's step on the
// service's own page, and no token or secret ever reaches this page (the daemon keeps the token in the keychain). The
// sign-in comes back to the daemon by itself (YouTube directly, Instagram and TikTok with the built-in app client through
// the Fishcut auth relay); only Instagram with your own app ends on a Facebook page whose whole address the person pastes
// here (`paste` on the connection; its state ties it to this sign-in).
// `useConnection` and `ConnectionStatus` are the same flow without the row of buttons: the settings dialog's 게시 section
// puts one 연결 button on each service's row (#1126).
import { useEffect, useState } from "react";
import { daemon, type PublishConnection, useCli } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { tr } from "@/shared/lib/page-language.ts";
import { Check } from "@/shared/ui/Check.tsx";
import { YoutubeTerms } from "@/shared/ui/YoutubeTerms.tsx";

const PLATFORMS = [
	["youtube", "YouTube"],
	["instagram", "Instagram"],
	["tiktok", "TikTok"],
] as const;

/** One connection the page started: the daemon opens the sign-in; this follows it until it is connected or failed. */
export function useConnection(onConnected: () => void | Promise<void>) {
	const [connection, setConnection] = useState<PublishConnection | null>(null);
	const [pasted, setPasted] = useState("");
	const [error, setError] = useState<string | null>(null);

	// follow a connection the daemon waits for
	useEffect(() => {
		if (!connection || connection.paste) return;
		if (connection.status !== "waiting") return;
		let live = true;
		const timer = setInterval(() => {
			daemon.connection(connection.id).then(
				(c) => {
					if (!live) return;
					if (c.status !== "waiting") {
						setConnection(c);
						if (c.status === "connected")
							void Promise.resolve(onConnected()).catch((reason) =>
								setError(errorMessage(reason)),
							);
					}
				},
				(e) => live && setError(errorMessage(e)),
			);
		}, 500);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [connection, onConnected]);

	const start = async (
		platform: string,
		options?: Parameters<typeof daemon.startConnection>[2],
	) => {
		setError(null);
		setPasted("");
		try {
			setConnection(await daemon.startConnection(platform, undefined, options));
		} catch (e) {
			setConnection(null);
			setError(errorMessage(e));
		}
	};

	const complete = async (igUserId?: string) => {
		if (!connection) return;
		setError(null);
		try {
			const c = await daemon.completeInstagram(connection.id, pasted, igUserId);
			setConnection(c);
			if (c.status === "connected")
				await Promise.resolve(onConnected()).catch((reason) =>
					setError(errorMessage(reason)),
				);
		} catch (e) {
			setError(errorMessage(e));
		}
	};

	return { connection, pasted, setPasted, error, start, complete };
}

export type ConnectionFlow = ReturnType<typeof useConnection>;

/** What a started connection shows: the browser was opened, the Instagram paste, the account pick, done or the error. */
export function ConnectionStatus({ flow }: { flow: ConnectionFlow }) {
	const cli = useCli();
	const { connection, pasted, setPasted, error, complete } = flow;
	return (
		<>
			{connection && connection.status !== "connected" ? (
				<div className="publish-connection" data-status={connection.status}>
					{connection.status === "failed" ? (
						<small
							className="reference-error"
							data-testid="publish-connect-error"
						>
							{connection.error
								? errorMessage(connection.error)
								: "연결하지 못했습니다"}
						</small>
					) : (
						<small className="dim" data-testid="publish-connect-opened">
							기본 브라우저에 {connection.platform} 로그인을 열었습니다. 그
							화면에서 허용하세요. 이 화면은 동의를 대신 누르지 않습니다.
							브라우저가 열리지 않았으면 터미널에서{" "}
							<code>
								{cli.command(`publish connect ${connection.platform}`)}
							</code>
							를 실행하고 출력된 주소를 여세요.
							{cli.menuNote ? ` ${cli.menuNote}` : ""}
						</small>
					)}
					{connection.paste && connection.status !== "failed" ? (
						<div className="publish-row">
							<input
								data-testid="publish-ig-paste"
								aria-label="로그인이 끝난 주소"
								placeholder="로그인이 끝난 뒤 주소창의 주소 전체"
								value={pasted}
								onChange={(e) => setPasted(e.currentTarget.value)}
							/>
							<button
								type="button"
								data-testid="publish-ig-complete"
								disabled={pasted.trim() === ""}
								onClick={() => void complete()}
							>
								붙여 넣기 완료
							</button>
						</div>
					) : null}
					{connection.status === "choose"
						? connection.choices?.map((c) => (
								<button
									key={c.igUserId}
									type="button"
									data-testid={`publish-ig-pick-${c.igUserId}`}
									onClick={() => void complete(c.igUserId)}
								>
									{c.username || c.pageName}
								</button>
							))
						: null}
				</div>
			) : null}
			{connection?.status === "connected" ? (
				<small className="dim" data-testid="publish-connect-done">
					연결했습니다
				</small>
			) : null}
			{error ? (
				<small className="reference-error" role="alert">
					{error}
				</small>
			) : null}
		</>
	);
}

const optionalAccess = [
	[
		"youtube",
		"manage",
		"YouTube 게시물 관리, 댓글과 자막",
		"YouTube post management, comments and captions",
	],
	["youtube", "revenue", "YouTube 수익", "YouTube revenue"],
	["instagram", "audio", "Instagram 음원", "Instagram audio"],
	[
		"instagram",
		"hashtags",
		"Instagram 해시태그 검색",
		"Instagram hashtag search",
	],
	["tiktok", "direct_post", "TikTok 직접 게시", "TikTok Direct Post"],
] as const;

export function useConnectionOptions(platform?: string) {
	const [selected, setSelected] = useState<Record<string, boolean>>({});
	const supported = optionalAccess.filter(([p]) => !platform || p === platform);
	function optionsFor(target: string) {
		return Object.fromEntries(
			supported
				.filter(([p, k]) => p === target && selected[k])
				.map(([, k]) => [k, true]),
		);
	}
	const checkboxes = (
		<details className="publish-consent">
			<summary>{tr("채널 연결 옵션", "Channel connection options")}</summary>
			{supported.map(([, key, ko, en]) => (
				<Check
					key={key}
					data-testid={`publish-request-${key}`}
					checked={!!selected[key]}
					onCheck={(checked) => setSelected({ ...selected, [key]: checked })}
				>
					{tr(ko, en)}
				</Check>
			))}
			{(!platform || platform === "instagram") && (
				<small data-testid="publish-token-notice">
					{tr(
						"Instagram 음원이나 해시태그 검색을 선택하면 이 기기의 키체인에 Facebook 사용자 토큰도 저장합니다.",
						"Selecting Instagram audio or hashtag search also saves the Facebook user token in this device’s keychain.",
					)}
				</small>
			)}
			<small>
				{tr(
					"선택한 뒤 해당 서비스에 다시 연결하고 브라우저에서 직접 허용하세요.",
					"Reconnect to the chosen service and grant access in your browser.",
				)}
			</small>
		</details>
	);
	return { optionsFor, checkboxes };
}

export function ConnectChannel({
	onConnected,
	ready,
}: {
	onConnected: () => void;
	/** Platforms whose app client is missing (false) get a disabled button; the settings dialog says why. */
	ready?: Partial<Record<string, boolean>>;
}) {
	const flow = useConnection(onConnected);
	const { optionsFor, checkboxes } = useConnectionOptions();
	return (
		<div className="publish-connect" data-testid="publish-connect">
			<div className="publish-row">
				{PLATFORMS.map(([id, label]) => (
					<button
						key={id}
						type="button"
						data-testid={`publish-connect-${id}`}
						disabled={ready?.[id] === false}
						onClick={() => void flow.start(id, optionsFor(id))}
					>
						{label} 연결
					</button>
				))}
			</div>
			<YoutubeTerms kind="connect" data-testid="publish-youtube-terms" />
			{checkboxes}
			<ConnectionStatus flow={flow} />
		</div>
	);
}
