// Coverr's logo (#1270). The Coverr API documentation (https://api.coverr.co/docs/, "Attribution") asks every API user to
// show Coverr's logo, clickable, next to the results, and hands out the official files itself (a white one and a dark
// one, SVG, in Coverr's public bucket). Fishcut does not copy the files into this source-public repository (they are
// Coverr's mark and the page grants showing them next to results, not redistributing them) and does not redraw them:
// the daemon reads the official file when Coverr results are on screen and serves it to the page. The read follows the
// same rules as every media file of a search source: https, this one host and these two paths, no key, no redirects,
// a size limit (media-search.ts readMedia). Decision: docs/decisions.md 2026-11-16 (#1270).
import { isLocalAddress } from "./api.ts";
import { type BrandVariant, httpsUrl } from "./media-search.ts";
import { ProviderError } from "./provider.ts";

export const COVERR_LOGO_HOST = "storage.googleapis.com";
export const COVERR_LOGO_LIMIT = 256 * 1024;
const PATHS: { readonly [v in BrandVariant]: string } = {
	white: "/coverr-public/logos/logo-white.svg",
	dark: "/coverr-public/logos/logo-dark.svg",
};

/** Is this the address of one of the two official logo files? */
export function coverrLogoAllowed(url: URL): boolean {
	return (
		url.hostname === COVERR_LOGO_HOST &&
		url.port === "" &&
		!url.search &&
		Object.values(PATHS).includes(url.pathname)
	);
}

/** The address a logo is read from: Coverr's bucket, or the fake service in tests (its base address is this machine). */
export function coverrLogoAddress(
	variant: BrandVariant,
	baseUrl: string,
): string {
	if (!Object.hasOwn(PATHS, variant))
		throw new ProviderError("bad_request", "variant is white or dark");
	const origin = isLocalAddress(baseUrl)
		? new URL(baseUrl).origin
		: `https://${COVERR_LOGO_HOST}`;
	return httpsUrl(`${origin}${PATHS[variant]}`) ?? "";
}

/** The logo bytes through a provider's bounded media reader; only SVG passes. */
export async function readCoverrLogo(
	read: (address: string) => Promise<{ bytes: Uint8Array; type: string }>,
	variant: BrandVariant,
	baseUrl: string,
): Promise<{ bytes: Uint8Array; type: string }> {
	const got = await read(coverrLogoAddress(variant, baseUrl));
	if (got.type !== "image/svg+xml")
		throw new ProviderError("bad_result", "Coverr 로고 파일 형식이 다릅니다");
	return got;
}
