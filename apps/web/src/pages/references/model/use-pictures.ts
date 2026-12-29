// The pictures of TikTok and Instagram cards that have none (glossary 후보 썸네일, #2229): a card on screen asks, the
// daemon fetches, and the card gets the same-origin file when it is stored. A dataset's row and a candidate are asked
// by their own routes.

import type { DiscoveryPreview } from "@fishcut/core/discovery";
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	createRequester,
	type Requester,
	type ThumbnailsState,
} from "@/entities/reference";
import {
	browseRow,
	candidatePictures,
	datasetPictures,
} from "../lib/requests.ts";

export function usePictures(
	/** A candidate's picture was stored: the list that holds it may be read again. */
	onStored?: () => void,
) {
	const [pictures, setPictures] = useState<Record<string, DiscoveryPreview>>(
		{},
	);
	const [paused, setPaused] = useState<ThumbnailsState | null>(null);
	const requesters = useRef(new Map<string, Requester>());
	/** The card of a dataset's row, by the dataset and the row. */
	const cards = useRef(new Map<string, string>());

	const stored = useRef(onStored);
	stored.current = onStored;

	const ask = useCallback((row: Pick<BrowseRow, "id" | "dataset">) => {
		const dataset = row.dataset;
		const key = dataset?.id ?? "";
		if (dataset) cards.current.set(`${dataset.id}/${dataset.row}`, row.id);
		let requester = requesters.current.get(key);
		if (!requester) {
			const show = (id: string, preview: DiscoveryPreview) =>
				setPictures((now) => ({ ...now, [id]: preview }));
			requester = createRequester({
				send: (ids) =>
					dataset ? datasetPictures(dataset.id, ids) : candidatePictures(ids),
				onAnswer: (answer) => {
					if (answer.thumbnails) setPaused(answer.thumbnails);
					for (const item of answer.items) {
						if (dataset) {
							const card = cards.current.get(`${dataset.id}/${item.id}`);
							if (card && item.picture)
								show(card, { kind: "image", url: item.picture });
						} else if (item.state === "stored") {
							stored.current?.();
							// a kept link 둘러보기 does not list answers 404; its own list was read again above
							void browseRow(item.id).then(
								({ preview }) => preview && show(item.id, preview),
								() => {},
							);
						}
					}
				},
			});
			requesters.current.set(key, requester);
		}
		requester.ask(dataset?.row ?? row.id);
	}, []);

	useEffect(
		() => () => {
			for (const requester of requesters.current.values()) requester.stop();
			requesters.current.clear();
		},
		[],
	);

	return { pictures, paused, ask };
}
