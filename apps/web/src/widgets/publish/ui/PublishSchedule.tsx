import type { ScheduleStatus } from "@fishcut/core/publishing";
import { useCallback, useEffect, useRef, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { tr } from "@/shared/lib/page-language.ts";
import { Button, LoaderIcon } from "@/shared/ui";
import { Field, Pick } from "./fields.tsx";
import { PublishFailureText } from "./PublishFailure.tsx";

type State = Awaited<ReturnType<typeof daemon.publishSchedules>>;
const scheduleLabel: Record<ScheduleStatus, string> = {
	scheduled: tr("기다림", "Waiting"),
	firing: tr("보내는 중", "Sending"),
	sent: tr("보냄", "Sent"),
	canceled: tr("취소됨", "Canceled"),
	failed: tr("실패", "Failed"),
	refused: tr("보내지 않음", "Refused"),
	missed: tr("놓침", "Missed"),
	uncertain: tr("서비스에서 결과 확인 필요", "Check the result on the service"),
};

export const localTime = (iso: string) =>
	new Date(iso).toLocaleString(tr("ko-KR", "en-US"), {
		dateStyle: "medium",
		timeStyle: "short",
	});

/** null means send now. An empty string means the person requested a schedule but has not picked a time yet. */
export function PublishTiming({
	value,
	onChange,
	youtube,
	draft,
}: {
	value: string | null;
	onChange: (s: string | null) => void;
	youtube: boolean;
	draft: boolean;
}) {
	return (
		<div className="reference-analysis">
			<h4>{tr("게시 시각", "Send time")}</h4>
			<Pick
				label={
					youtube ? tr("공개 시각", "Publish at") : tr("보낼 시각", "Send at")
				}
				data-testid="publish-timing"
				value={value === null ? "now" : "later"}
				onPick={(time) => onChange(time === "now" ? null : "")}
				options={[
					[
						"now",
						draft
							? tr("지금 초안 보내기", "Send draft now")
							: tr("지금 올리기", "Upload now"),
					],
					[
						"later",
						youtube
							? tr("YouTube 예약 공개", "Schedule on YouTube")
							: draft
								? tr("초안 전송 예약", "Schedule draft")
								: tr("게시 예약", "Schedule upload"),
					],
				]}
			/>
			{value !== null && (
				<>
					<Field
						label={tr("날짜와 시각", "Date and time")}
						type="datetime-local"
						data-testid="publish-at"
						value={value}
						onText={onChange}
					/>
					<small className="dim">
						{tr("시간대", "Time zone")}{" "}
						{Intl.DateTimeFormat().resolvedOptions().timeZone}.{" "}
						{youtube
							? tr(
									"지금 비공개로 올리고 YouTube가 정한 시각에 공개합니다.",
									"Upload privately now. YouTube will make the video public at the chosen time.",
								)
							: draft
								? tr(
										"정한 시각에 받은편지함으로 초안을 보냅니다. TikTok 앱에서 직접 게시하세요.",
										"Send a draft to your inbox at the chosen time. Finish posting in TikTok.",
									)
								: tr(
										"이 Mac에서 정한 시각에 보냅니다. 덮개를 닫거나 잠자기에 들어가면 놓칠 수 있습니다.",
										"This Mac sends the upload. Keep the lid open and the Mac awake.",
									)}
					</small>
				</>
			)}
		</div>
	);
}

export function PublishSchedules({
	channels,
	version,
	onRecord,
}: {
	channels: { id: string; name: string }[];
	version: number;
	onRecord: (recordId: string) => Promise<void>;
}) {
	const [state, setState] = useState<State>();
	const [error, setError] = useState("");
	const [canceling, setCanceling] = useState("");
	const readId = useRef(0);
	const refresh = useCallback(async () => {
		const generation = ++readId.current;
		try {
			const next = await daemon.publishSchedules();
			if (readId.current === generation) {
				setState(next);
				setError("");
			}
		} catch (e) {
			if (readId.current === generation) setError(errorMessage(e));
		}
	}, []);
	const active = state?.schedules.some(
		(s) => s.status === "scheduled" || s.status === "firing",
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: creating a schedule invalidates the previous list, even when it was empty.
	useEffect(() => {
		void refresh();
		const interval = active ? window.setInterval(refresh, 15000) : undefined;
		return () => {
			readId.current++;
			window.clearInterval(interval);
		};
	}, [version, active, refresh]);
	const cancel = async (id: string) => {
		setCanceling(id);
		try {
			await daemon.cancelPublishSchedule(id);
			await refresh();
		} catch (e) {
			await refresh();
			setError(errorMessage(e));
		} finally {
			setCanceling("");
		}
	};
	return (
		<div className="reference-analysis" data-testid="publish-schedules">
			<div className="publish-row">
				<h4>{tr("게시 예약", "Scheduled uploads")}</h4>
				<Button
					variant="ghost"
					data-testid="publish-schedules-refresh"
					onClick={() => void refresh()}
				>
					{tr("새로 고침", "Refresh")}
				</Button>
			</div>
			{error && (
				<small className="reference-error" role="alert">
					{error}
				</small>
			)}
			{active && (
				<small
					data-testid="publish-sleep-hold"
					className={state?.sleep_hold ? "dim" : "reference-error"}
				>
					{state?.sleep_hold
						? tr(
								"Mac의 자동 잠자기를 막고 있습니다.",
								"Automatic sleep is suspended.",
							)
						: tr(
								"Mac의 자동 잠자기를 막지 못했습니다.",
								"This Mac may go to sleep.",
							)}{" "}
					{tr(
						"덮개를 닫거나 직접 재우면 예약을 놓칠 수 있습니다.",
						"Closing the lid or putting this Mac to sleep may prevent delivery.",
					)}
					{state?.sleep_hold_error &&
						` ${errorMessage(state.sleep_hold_error)}`}
				</small>
			)}
			{state?.schedules.length === 0 && (
				<small className="dim">
					{tr(
						"이 Mac에 맡긴 예약이 없습니다.",
						"No uploads scheduled on this Mac.",
					)}
				</small>
			)}
			<ul className="publish-lines">
				{state?.schedules.map((s) => (
					<li
						key={s.id}
						data-testid={`publish-schedule-${s.id}`}
						data-status={s.status}
					>
						<b>{s.title || s.id}</b> -{" "}
						{channels.find((c) => c.id === s.channelId)?.name ?? s.channelId} (
						{s.platform})
						<div>
							<time dateTime={s.at}>{localTime(s.at)}</time> /{" "}
							{scheduleLabel[s.status]}
						</div>
						{s.error && <PublishFailureText error={s.error} />}
						{s.status === "scheduled" && (
							<Button
								data-testid={`publish-cancel-${s.id}`}
								icon={canceling === s.id ? <LoaderIcon spinning /> : undefined}
								disabled={!!canceling}
								onClick={() => void cancel(s.id)}
							>
								{canceling === s.id
									? tr("취소 중", "Canceling")
									: tr("예약 취소", "Cancel schedule")}
							</Button>
						)}
						{s.recordId && (
							<Button
								onClick={() => {
									if (s.recordId)
										void onRecord(s.recordId).catch((e) =>
											setError(errorMessage(e)),
										);
								}}
							>
								{tr("게시 기록 보기", "View publishing record")}
							</Button>
						)}
					</li>
				))}
			</ul>
		</div>
	);
}
