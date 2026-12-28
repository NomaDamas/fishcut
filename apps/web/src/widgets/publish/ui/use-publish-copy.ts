// The server owns the saved words and history. The form overlays only fields edited in this window.
import { useCallback, useRef, useState } from "react";
import { daemon, type PublishCopyState } from "@/shared/api";

type CopyPatch = Exclude<
	Parameters<typeof daemon.savePublishCopy>[1],
	{ restore: number }
>;

export function usePublishCopy(projectId: string) {
	const [saved, setSaved] = useState<PublishCopyState | null>(null);
	const [draft, setDraft] = useState<CopyPatch>({});
	// A new patch object identifies each edit even when an input changes back to the same text.
	const pending = useRef(new Map<keyof CopyPatch, CopyPatch>());
	// Two saves may capture the same edit before its response arrives. Apply it just once.
	const applied = useRef(new WeakSet<CopyPatch>());
	const tail = useRef(Promise.resolve());
	const inOrder = useCallback(<T>(request: () => Promise<T>) => {
		const next = tail.current.then(request);
		// A failed request still releases the next one; the caller sees that request's error.
		tail.current = next.then(
			() => {},
			() => {},
		);
		return next;
	}, []);
	const refresh = useCallback(
		() =>
			inOrder(async () => {
				setSaved(await daemon.publishCopy(projectId));
			}),
		[inOrder, projectId],
	);

	function edit<K extends keyof CopyPatch>(
		field: K,
		value: Required<CopyPatch>[K],
	) {
		const patch = { [field]: value };
		pending.current.set(field, patch);
		setDraft((current) => ({ ...current, ...patch }));
	}

	function acknowledge(snapshot: Map<keyof CopyPatch, CopyPatch>) {
		for (const [field, patch] of snapshot) {
			applied.current.add(patch);
			if (pending.current.get(field) === patch) pending.current.delete(field);
		}
		setDraft(Object.assign({}, ...pending.current.values()));
	}

	function save() {
		const snapshot = new Map(pending.current);
		return inOrder(async () => {
			const change: CopyPatch = {};
			for (const patch of snapshot.values())
				if (!applied.current.has(patch)) Object.assign(change, patch);
			if (Object.keys(change).length === 0) return;
			setSaved(await daemon.savePublishCopy(projectId, change));
			acknowledge(snapshot);
		});
	}

	function restore(index: number) {
		const snapshot = new Map(pending.current);
		return inOrder(async () => {
			setSaved(await daemon.savePublishCopy(projectId, { restore: index }));
			acknowledge(snapshot);
		});
	}

	return {
		history: saved?.history ?? [],
		title: draft.title ?? saved?.copy?.title ?? "",
		description: draft.description ?? saved?.copy?.description ?? "",
		tags: draft.tags ?? saved?.copy?.tags ?? [],
		pinned: draft.pinned_comment ?? saved?.copy?.pinnedComment ?? "",
		edit,
		save,
		restore,
		refresh,
	};
}
