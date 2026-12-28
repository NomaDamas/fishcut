// The order of the projects the start window lists (#1733). 모든 영상's 최근 연 순 reads the daemon's `opened_at` (when a
// client last opened the project); the 이어서 만들기 row puts `app_opened_at` before it (when a person did, #2656).
export { sortProjects } from "@/entities/project";

export type WallSort = "recent" | "name";

export const WALL_SORTS: readonly { id: WallSort; label: string }[] = [
	{ id: "recent", label: "최근 연 순" },
	{ id: "name", label: "이름 순" },
];

export const DEFAULT_WALL_SORT: WallSort = "recent";

export const isWallSort = (value: unknown): value is WallSort =>
	WALL_SORTS.some((s) => s.id === value);
