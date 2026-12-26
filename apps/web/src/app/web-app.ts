// Only workspaces advertise installation. A fragment-only transition after
// redeeming an invitation keeps the document alive, so observe hash changes.
export function enableWorkspaceWebApp() {
	const path = location.pathname;
	if (
		window.fishcutDesktop ||
		(path !== "/" && path !== "/mobile/") ||
		location.search
	)
		return;
	if (path === "/" && !window.isSecureContext) return;
	const manifest = document.createElement("link");
	manifest.rel = "manifest";
	manifest.href = `${path}workspace.webmanifest`;
	manifest.crossOrigin = "use-credentials";
	const touchIcon = document.createElement("link");
	touchIcon.rel = "apple-touch-icon";
	touchIcon.sizes.add("180x180");
	touchIcon.href = `${path}fishcut-180.png`;
	const appleTitle = document.createElement("meta");
	appleTitle.name = "apple-mobile-web-app-title";
	appleTitle.content = "Fishcut";
	const standalone = document.createElement("meta");
	standalone.name = "mobile-web-app-capable";
	standalone.content = "yes";
	function sync() {
		if (location.hash.startsWith("#/pair/")) {
			manifest.remove();
			touchIcon.remove();
			appleTitle.remove();
			standalone.remove();
			return;
		}
		if (manifest.isConnected) return;
		document.head.append(manifest, touchIcon, appleTitle, standalone);
		// Plain HTTP on the LAN can use the normal browser even when installation
		// or workers are unavailable (including restricted browser profiles).
		if (window.isSecureContext && "serviceWorker" in navigator) {
			void navigator.serviceWorker
				.register(`${path}fishcut-worker.js`, {
					scope: path,
					updateViaCache: "none",
				})
				.catch(() => {});
		}
	}
	sync();
	window.addEventListener("hashchange", sync);
}
