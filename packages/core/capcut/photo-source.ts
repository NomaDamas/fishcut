// The source tag the CapCut codec puts on a directly imported still photo.
import type { Asset } from "../document/index.ts";

export function isCapCutPhoto(asset: Asset): boolean {
	return (
		asset.kind === "image" &&
		asset.capcut?.list === "videos" &&
		asset.capcut?.type === "photo" &&
		(asset.capcut.freeze === null || asset.capcut.freeze === undefined)
	);
}
