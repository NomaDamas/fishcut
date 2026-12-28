// Which segment the person picked. View state: it is not in the document and is not undoable.
import { Store } from "@/shared/lib";

export class Selection {
	readonly store = new Store<string | null>(null);

	select(segmentId: string | null): void {
		this.store.set(segmentId);
	}

	get current(): string | null {
		return this.store.get();
	}
}
