// The order and the period in 레퍼런스 찾기's toolbar (#2660): 둘러보기 has both, 보관함 an order of its own.
import type { BrowseSort } from "@fishcut/core/discovery/browse";
import type { ShelfSort } from "@fishcut/core/discovery/shelf";
import { Tabs } from "@/shared/ui";
import s from "./references.module.css";

const PERIODS = [
	["7", "7일"],
	["30", "30일"],
	["90", "90일"],
	["all", "전체"],
] as const;
export type Period = (typeof PERIODS)[number][0];

export function Orders({
	tab,
	sort,
	onSort,
	period,
	onPeriod,
	shelfSort,
	onShelfSort,
}: {
	tab: "browse" | "shelf";
	sort: BrowseSort;
	onSort(sort: BrowseSort): void;
	period: Period;
	onPeriod(period: Period): void;
	shelfSort: ShelfSort;
	onShelfSort(sort: ShelfSort): void;
}) {
	return (
		<div className={s.orders}>
			{tab === "browse" ? (
				<>
					<span title="반응순은 서비스마다 반응이 많은 것부터 섞어 보입니다">
						<Tabs<BrowseSort>
							look="segmented"
							ariaLabel="순서"
							value={sort}
							onValueChange={onSort}
							items={[
								{ id: "reaction", label: "반응순", testId: "sort-reaction" },
								{ id: "newest", label: "최신순", testId: "sort-newest" },
							]}
						/>
					</span>
					<Tabs<Period>
						look="segmented"
						ariaLabel="기간"
						value={period}
						onValueChange={onPeriod}
						items={PERIODS.map(([id, label]) => ({
							id,
							label,
							testId: `period-${id}`,
						}))}
					/>
				</>
			) : (
				<Tabs<ShelfSort>
					look="segmented"
					ariaLabel="순서"
					value={shelfSort}
					onValueChange={onShelfSort}
					items={[
						{ id: "added", label: "담은 순", testId: "sort-added" },
						{ id: "views", label: "만든 영상 조회순", testId: "sort-views" },
					]}
				/>
			)}
		</div>
	);
}
