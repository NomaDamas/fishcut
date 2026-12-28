import { useState } from "react";
import { type InsertInto, insertAtPlayhead } from "@/features/edit";

/** The 타임라인에 추가 of a generated asset, one press at a time. */
export function useInsert(into: InsertInto) {
	const [inserting, setInserting] = useState(false);
	const insert = async (assetId: string, label: string) => {
		if (inserting) return;
		setInserting(true);
		try {
			await insertAtPlayhead(into, [assetId], label);
		} finally {
			setInserting(false);
		}
	};
	return { inserting, insert };
}
