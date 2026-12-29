// What the cards of this screen can do; the page makes it once and every wall uses it.
import type { DiscoveryPreview } from "@fishcut/core/discovery";
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import type { KeepButton, PosterProps } from "./Poster.tsx";

export interface CardTools {
	/** Pictures that came after the lists were read, by card. */
	pictures: Readonly<Record<string, DiscoveryPreview>>;
	askPicture(row: Pick<BrowseRow, "id" | "dataset">): void;
	keepOf(row: BrowseRow): KeepButton | undefined;
	actionOf(row: BrowseRow): PosterProps["action"];
	onCreator(row: BrowseRow): void;
}
