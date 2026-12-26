// 카드 미리보기 (glossary, #1162): a 글자 효과, 글자 조합 or 내 프리셋 card's click shows in the 미리보기 what its + would
// put at the playhead, without an edit (CapCut식 동작). The text panel asks the daemon for a dry run of those commands
// (`daemon.dryRun`, with its text layout) and puts the answer here; the preview widget draws it looping over the
// cards's span instead of the document, and clears it when the document changes, on Esc or on 닫기.
import type { VideoDocument } from "@fishcut/core/document";
import type { TextTable } from "@fishcut/core/planner";
import type { FontInfo } from "@/shared/api";
import { Store } from "@/shared/lib";

export interface CardPreview {
	/** The card's test id, so the panel can mark the card it shows. */
	readonly key: string;
	/** What the 미리보기 head says, e.g. "글자 효과 - 파란 빛". */
	readonly label: string;
	/** The document the dry run started from: once the real one moves on, the preview is stale. */
	readonly base: VideoDocument;
	readonly doc: VideoDocument;
	readonly table: TextTable;
	readonly fonts: FontInfo[];
	readonly from_us: number;
	readonly to_us: number;
}

export const cardPreview = new Store<CardPreview | null>(null);
