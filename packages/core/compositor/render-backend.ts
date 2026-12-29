export const CHROMIUM_RENDER_BACKEND = "chromium-v1";
export const RUST_RASTER_RENDER_BACKEND = "rust-raster-v1";

export function renderBackendForNativePlan(hasNativePlan: boolean): string {
	return hasNativePlan ? RUST_RASTER_RENDER_BACKEND : CHROMIUM_RENDER_BACKEND;
}
