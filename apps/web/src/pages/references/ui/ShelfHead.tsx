// The buttons over 보관함 (#2660): what became of each reference, the services, and the creator it is narrowed to.
import type {
	ShelfEntry,
	ShelfPlatform,
	ShelfState,
} from "@fishcut/core/discovery/shelf";
import {
	type Maker,
	SHELF_STATE_NAMES,
	shelfServices,
	stateCounts,
} from "../lib/shelf.ts";
import { Chip, ServiceChoices } from "./Chips.tsx";
import s from "./references.module.css";

export function ShelfHead({
	entries,
	narrowed,
	state,
	onState,
	service,
	onService,
	creator,
	onCreator,
}: {
	entries: readonly ShelfEntry[];
	/** `entries` of the picked service and creator: what the state buttons count. */
	narrowed: readonly ShelfEntry[];
	state: ShelfState | undefined;
	onState(state: ShelfState | undefined): void;
	service: ShelfPlatform | undefined;
	onService(service: ShelfPlatform | undefined): void;
	creator: Maker | undefined;
	onCreator(creator: Maker | undefined): void;
}) {
	return (
		<>
			<div className={s.row}>
				<div className={s.chips} data-testid="shelf-states">
					<Chip
						pressed={state === undefined}
						count={narrowed.length}
						onPress={() => onState(undefined)}
					>
						전체
					</Chip>
					{stateCounts(narrowed).map((of) => (
						<Chip
							key={of.state}
							pressed={state === of.state}
							count={of.count}
							testId={`shelf-${of.state}`}
							onPress={() => onState(of.state)}
						>
							{SHELF_STATE_NAMES[of.state]}
						</Chip>
					))}
				</div>
				<ServiceChoices
					choices={shelfServices(entries)}
					value={service}
					onPick={onService}
				/>
			</div>
			{creator !== undefined && (
				<div className={s.chips}>
					<Chip onPress={() => onCreator(undefined)}>{creator.name} 빼기</Chip>
				</div>
			)}
		</>
	);
}
