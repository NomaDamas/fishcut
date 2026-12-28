// The page's early script (#1682): the saved theme on <html> before the first paint. apps/web/build.ts builds it on
// its own as a classic, blocking <script> in index.html's head: the bundled main.tsx is a module script, which waits
// for the whole page to be parsed and can run after the first paint. It imports theme.ts directly, not the
// shared/lib index, so it stays a few hundred bytes without React.
import { markSavedTheme } from "@/shared/lib/theme.ts";

markSavedTheme();
