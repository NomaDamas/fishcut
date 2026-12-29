// The 레퍼런스 panel's list (glossary 레퍼런스): one row a reference. A press on the name chooses it, and while any stands
// beside the preview gives the chosen one's place to it; 「나란히」 and 「빼기」 put it beside the preview and take it away
// (같이 보기, #2991: features/playback ReferenceView `pick`, `open`, `close`).
import type { Asset } from "@fishcut/core/document";
import { useId } from "react";
import { MAX_BESIDE, type ReferenceView } from "@/features/playback";
import { formatTime, useStoreValue } from "@/shared/lib";
import { Button, PlusIcon } from "@/shared/ui";
import { lengthOf } from "../lib/analysis-view.ts";
import s from "./ReferenceList.module.css";

const intoSight = (row: HTMLLIElement | null) =>
	row?.scrollIntoView({ block: "nearest" });

export function ReferenceList({
	references,
	chosenId,
	addedId,
	together,
}: {
	references: readonly Asset[];
	chosenId: string | undefined;
	/** The row to bring into sight once. */
	addedId: string | undefined;
	together: ReferenceView;
}) {
	const placed = useStoreValue(together.store, (state) => state.placed);
	const whyFull = useId();
	const full = placed.length >= MAX_BESIDE && references.length > placed.length;
	return (
		<>
			<ul className={s.list} aria-label="레퍼런스 목록">
				{references.map((reference) => {
					const { id } = reference;
					const name = reference.name ?? id;
					const length = lengthOf(reference);
					const beside = placed.includes(id);
					return (
						<li
							key={id}
							ref={id === addedId ? intoSight : undefined}
							data-chosen={id === chosenId ? "" : undefined}
						>
							<button
								type="button"
								className={s.name}
								aria-pressed={id === chosenId}
								title={name}
								data-testid={`reference-${id}`}
								onClick={() => together.pick(id, length ?? 0)}
							>
								<span>{name}</span>
								<small className="mono">
									{length === undefined ? "" : formatTime(length)}
								</small>
							</button>
							<Button
								className={s.place}
								aria-label={beside ? `${name} 빼기` : `${name} 나란히 놓기`}
								aria-describedby={full && !beside ? whyFull : undefined}
								disabled={full && !beside}
								data-beside={beside ? "" : undefined}
								data-testid={`reference-place-${id}`}
								onClick={() =>
									beside ? together.close(id) : together.open(id, length ?? 0)
								}
							>
								{beside ? null : <PlusIcon size={12} />}
								{beside ? "빼기" : "나란히"}
							</Button>
						</li>
					);
				})}
			</ul>
			{full ? (
				<p id={whyFull} className={s.full} data-testid="reference-full">
					{MAX_BESIDE}개까지 나란히 놓을 수 있습니다. 더 보려면 하나를 빼거나
					이름을 눌러 고른 칸을 바꾸세요.
				</p>
			) : null}
		</>
	);
}
