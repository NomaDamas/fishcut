import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initTheme } from "@/shared/lib";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
// after App: the parts' CSS Modules (shared/ui *.module.css) come first in the bundle, so this sheet's layout and
// context rules win a tie with a part's look, as they did when the look lived at the top of this file (#1234)
import "./styles.css";
import { enableWorkspaceWebApp } from "./web-app.ts";

// the early script (theme-early.ts) already put the saved theme on <html> before the first paint; this applies the
// same choice to the theme store and the desktop window and follows system changes
initTheme();
enableWorkspaceWebApp();
const root = document.getElementById("root");
if (!root) throw new Error("no #root element");
createRoot(root).render(
	<StrictMode>
		<ErrorBoundary>
			<App />
		</ErrorBoundary>
	</StrictMode>,
);
