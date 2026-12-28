// The wait for 지표 (#2619, #2657): the shapes of the loaded screen, on the frames its parts use, so nothing moves when
// the numbers come. A period with 「공개 범위 모름」, or channels that fill more lines than these, is taller than this.
import {
	Skeleton,
	SkeletonBlock,
	SkeletonLine,
	SkeletonPoster,
} from "@/shared/ui";
import channel from "./ChannelButtons.module.css";
import s from "./MetricsSkeleton.module.css";
import view from "./MetricsView.module.css";
import tone from "./ToneButtons.module.css";
import top from "./TopNumbers.module.css";
import graph from "./VideoGraph.module.css";
import table from "./VideoTable.module.css";

// widths of the made-up shapes; a phone's tone buttons have no share and are narrower
const PILLS = ["104px", "178px", "174px", "134px", "136px", "136px"];
const FACTS = [
	["64px", "58px", "66px"],
	["50px", "46px", "94px"],
	["62px", "52px", "92px"],
] as const;
const TONES = ["113px", "138px", "121px"];
const PHONE_TONES = ["89px", "110px", "82px"];
/** Bar heights from the 평소 line, under it below zero. */
const BARS = [
	62, 8, 24, -34, 12, 40, -40, 9, 16, 70, -30, 14, 10, 92, 20, 12, 36, -36, 50,
	11, 64,
];
const BASE = 138;
const ROWS = ["88%", "92%", "90%", "56%", "94%", "80%", "92%"];
const CELLS = ["40px", "52px", "38px", "62px", "40px", "40px", "40px", "40px"];

/** One video's picture and words. */
const video = (width: string) => (
	<>
		<span>
			<SkeletonPoster />
		</span>
		<span className={s.words}>
			<SkeletonLine width={width} />
			<SkeletonLine width="42%" />
		</span>
	</>
);

export function MetricsSkeleton({ phone }: { phone: boolean }) {
	return (
		<div className={view.view} data-phone={phone || undefined}>
			<Skeleton label="지표를 불러오는 중..." className={s.waiting}>
				<span
					className={`${channel.row} ${s.pills}`}
					data-phone={phone || undefined}
				>
					{PILLS.map((width, i) => (
						<SkeletonBlock
							// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of shapes
							key={i}
							width={width}
							height={phone ? 44 : 32}
						/>
					))}
				</span>
				<div className={view.section}>
					<div className={top.top}>
						<div className={s.hero}>
							<SkeletonLine width="150px" />
							<SkeletonBlock width="176px" height={34} />
							<SkeletonLine width="228px" />
						</div>
						<div className={top.facts}>
							{FACTS.map(([label, value, note]) => (
								<div key={label} className={s.fact}>
									<SkeletonLine width={label} />
									<SkeletonBlock width={value} height={18} />
									<SkeletonLine width={note} />
								</div>
							))}
						</div>
					</div>
					<div className={view.controls}>
						<span className={tone.tones}>
							{(phone ? PHONE_TONES : TONES).map((width) => (
								<SkeletonBlock
									key={width}
									width={width}
									height={phone ? 44 : 32}
								/>
							))}
						</span>
						<SkeletonBlock
							width={phone ? "182px" : "131px"}
							height={phone ? 50 : 30}
						/>
					</div>
					{/* 7일, where the page opens, mostly has few videos: the narrow graph is then lower */}
					<div className={graph.graph} data-few>
						<span className={graph.line} style={{ top: BASE }} />
						{BARS.map((height, k) => (
							<span
								// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of shapes
								key={k}
								className={s.day}
								style={{
									left: `calc(50px + (100% - 50px) * ${k / BARS.length})`,
								}}
							>
								<span
									className={s.bar}
									style={{ top: height < 0 ? BASE : BASE - height }}
								>
									<SkeletonBlock height={Math.abs(height)} />
								</span>
								<span className={s.strip}>
									<SkeletonPoster />
								</span>
							</span>
						))}
					</div>
					<div className={s.caption}>
						<SkeletonLine width="min(420px, 80%)" />
						{phone ? <SkeletonLine width="56%" /> : null}
					</div>
				</div>
				<div className={view.list}>
					<div className={view.head}>
						<SkeletonBlock width="62px" height={15} />
					</div>
					{phone ? (
						<>
							<SkeletonBlock height={44} />
							<span className={s.lines}>
								{ROWS.map((width, k) => (
									<span
										// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of shapes
										key={k}
										className={s.line}
									>
										{video(width)}
									</span>
								))}
							</span>
						</>
					) : (
						<div className={table.frame}>
							<div className={table.wide}>
								<span className={s.thead} />
								{ROWS.map((width, k) => (
									<span
										// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of shapes
										key={k}
										className={s.row}
									>
										<span className={s.pin}>
											<span className={table.video}>{video(width)}</span>
										</span>
										{CELLS.map((cell, i) => (
											<span
												// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of shapes
												key={i}
												className={s.cell}
											>
												<SkeletonLine width={cell} />
											</span>
										))}
									</span>
								))}
							</div>
						</div>
					)}
					<div className={s.more}>
						<SkeletonLine width="78px" />
					</div>
				</div>
			</Skeleton>
		</div>
	);
}
