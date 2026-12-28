// The channel row of 지표 (#2657): 모든 채널, then each channel with its service, name and number of 영상 in the period.
// A channel whose numbers are withheld keeps its button and says so (#336).
import type { ChannelMetricsRead } from "@/shared/api";
import { compactCount, serviceName } from "@/shared/lib";
import { AllChannelsIcon, PlusIcon } from "@/shared/ui";
import { count, followerWord } from "../lib/numbers.ts";
import s from "./ChannelButtons.module.css";
import { SERVICE_ICON } from "./service-icons.tsx";

export type ChannelChoice = {
	channel: ChannelMetricsRead;
	/** 영상 in the period. */
	videos: number;
	/** The most `videos` can be in any period. */
	most: number;
	followers: number | undefined;
};

/** A number with the room of the most it can be: another period moves no button, and nothing under the row. */
const Count = ({ value, most }: { value: number; most: number }) => (
	<span className={s.count} data-most={count(Math.max(value, most))}>
		{count(value)}
	</span>
);

const about = ({ channel, followers }: ChannelChoice) =>
	[
		channel.withheld
			? channel.name
			: `${serviceName(channel.platform)} ${channel.name}`,
		followers === undefined
			? undefined
			: `${followerWord(channel.platform)} ${compactCount(followers)}`,
		channel.connected ? undefined : "연결 안 됨",
	]
		.filter(Boolean)
		.join(", ");

export function ChannelButtons({
	choices,
	total,
	most,
	value,
	onPick,
	onConnect,
	phone = false,
}: {
	choices: readonly ChannelChoice[];
	/** 영상 of every channel in the period. */
	total: number;
	/** The most `total` can be in any period. */
	most: number;
	value: string | undefined;
	onPick(id: string | undefined): void;
	/** Absent where channels cannot be connected (a remote address). */
	onConnect?: () => void;
	/** The row scrolls sideways instead of wrapping, with taller buttons. */
	phone?: boolean;
}) {
	const buttons = choices.map((choice) => (
		<button
			key={choice.channel.id}
			type="button"
			className={s.channel}
			aria-pressed={value === choice.channel.id}
			title={about(choice)}
			data-testid={`metrics-channel-${choice.channel.id}`}
			onClick={() => onPick(choice.channel.id)}
		>
			{SERVICE_ICON[choice.channel.platform]}
			{choice.channel.name}
			{choice.channel.withheld ? (
				<span className={s.count}>지표 숨김</span>
			) : (
				<Count value={choice.videos} most={choice.most} />
			)}
		</button>
	));
	return (
		<fieldset
			className={s.row}
			aria-label="채널"
			data-phone={phone || undefined}
			data-testid="metrics-channels"
		>
			<button
				type="button"
				className={s.channel}
				aria-pressed={value === undefined}
				data-testid="metrics-channel-all"
				onClick={() => onPick(undefined)}
			>
				<AllChannelsIcon size={14} />
				모든 채널
				<Count value={total} most={most} />
			</button>
			{buttons.slice(0, -1)}
			{/* the last channel takes 채널 연결 along to the next line: a lone + there reads as nothing */}
			<span className={s.last}>
				{buttons.at(-1)}
				{onConnect ? (
					<button
						type="button"
						className={`${s.channel} ${s.add}`}
						aria-label="채널 연결"
						title="채널 연결"
						data-testid="metrics-channel-add"
						onClick={onConnect}
					>
						<PlusIcon size={14} />
					</button>
				) : null}
			</span>
		</fieldset>
	);
}
