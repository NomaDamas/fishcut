// 지표 on a phone (#2520): the Mac's numbers in the phone's window, and the button that has the Mac read them again from every
// connected channel (#2719). The channels themselves are connected on the Mac.
import type { ReactNode } from "react";
import {
	BackIcon,
	PhoneBar,
	type PhoneEnter,
	PhoneIconButton,
	PhoneScreen,
	RefreshIcon,
	Tabs,
	useKeptScroll,
	usePhoneNotice,
} from "@/shared/ui";
import { channelsLeft, LastSync, phoneSyncLine } from "./ChannelSync.tsx";
import {
	MetricsBody,
	RANGE_ITEMS,
	rangeOf,
	useMetricsPage,
} from "./MetricsPage.tsx";
import s from "./PhoneMetrics.module.css";

interface PhoneMetricsProps {
	enter: PhoneEnter;
	onBack(): void;
}

/** `locked` is why this phone may not read them; the daemon refuses the numbers then, so nothing asks for them. */
export function PhoneMetrics({
	locked,
	...props
}: PhoneMetricsProps & { locked: ReactNode }) {
	return locked ? (
		<PhoneScreen enter={props.enter} data-testid="metrics-page">
			<MetricsBar onBack={props.onBack} />
			<div className={`${s.scroll} ${s.locked}`}>
				<p className={s.why}>
					지표는 AI 작업실을 쓸 수 있는 기기에서만 보입니다.
				</p>
				{locked}
			</div>
		</PhoneScreen>
	) : (
		<Metrics {...props} />
	);
}

const MetricsBar = ({
	onBack,
	sub,
	children,
}: {
	onBack(): void;
	sub?: ReactNode;
	children?: ReactNode;
}) => (
	<PhoneBar
		lead={
			<PhoneIconButton label="뒤로" onClick={onBack}>
				<BackIcon />
			</PhoneIconButton>
		}
		title="지표"
		sub={sub}
	>
		{children}
	</PhoneBar>
);

function Metrics({ enter, onBack }: PhoneMetricsProps) {
	const notify = usePhoneNotice();
	const page = useMetricsPage({
		say: (text, failed) => notify({ text, failed }),
	});
	const scroll = useKeptScroll("metrics");
	const { state, readFrom, head, sync } = page;
	return (
		<PhoneScreen enter={enter} data-testid="metrics-page">
			<MetricsBar
				onBack={onBack}
				{...(head && {
					// the line holds its place while the numbers are read, so nothing under it moves
					sub:
						phoneSyncLine(sync) ??
						(state && readFrom ? (
							<LastSync sync={sync.view} channels={readFrom} />
						) : (
							"\u00a0"
						)),
				})}
			>
				{head && (
					<PhoneIconButton
						label="동기화"
						disabled={!state || sync.pressed !== null}
						onClick={() => void sync.sync()}
					>
						<RefreshIcon
							spinning={sync.pressed !== null || channelsLeft(sync.state) > 0}
						/>
					</PhoneIconButton>
				)}
			</MetricsBar>
			{head && (
				<Tabs
					look="page"
					ariaLabel="기간"
					testId="metrics-range"
					value={String(page.range)}
					onValueChange={(id) => page.setRange(rangeOf(id))}
					items={RANGE_ITEMS}
				/>
			)}
			<div ref={scroll} className={s.scroll}>
				<MetricsBody page={page} phone />
			</div>
		</PhoneScreen>
	);
}
