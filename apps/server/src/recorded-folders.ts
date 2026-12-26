// The folders the data folder's records name (#2726): publish records (those kept for a disconnected channel too,
// #2770), both sides of the lines of 새 판 (publishing state) and the values a person set for 완료. All are found by a
// folder's path, so a new project at one of these paths would start out published or done, and show the earlier one's
// results. The daemon takes another name.
import type { PublishingStore } from "@fishcut/core/publishing";
import { safeDiagnostic } from "./errors.ts";
import type { ProjectDoneStore } from "./project-done.ts";

export function recordedFolders(
	publishing: PublishingStore,
	done: ProjectDoneStore,
): string[] {
	// a project can always be made: a store that cannot be read names nothing, and neither does an entry that is read
	// but holds no path (only the shape of each file is checked when it is read)
	const read = (what: string, paths: () => unknown[]): string[] => {
		try {
			return paths().filter((path) => typeof path === "string");
		} catch (error) {
			console.error(`${what} cannot be read; new folders do not avoid them`, {
				error: safeDiagnostic(error),
			});
			return [];
		}
	};
	return [
		...read("publish records", () =>
			publishing.records().map((r) => r.project),
		),
		...read("kept publish records", () => publishing.preservedProjects()),
		...read("publishing state", () =>
			Object.entries(publishing.state().editions ?? {}).flat(),
		),
		// reads as empty by itself when damaged, and says so in the log
		...done.read().map((e) => e.path),
	];
}
