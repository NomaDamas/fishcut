// A UI part's CSS Module (`X.module.css` next to `X.tsx`, AGENTS.md 디자인 시스템): Bun bundles it and hands back
// the map of its class names to the hashed names.
declare module "*.module.css" {
	const classes: Readonly<Record<string, string>>;
	export default classes;
}

// The app's global sheet (app/styles.css), imported for its side effect only.
declare module "*/styles.css";
