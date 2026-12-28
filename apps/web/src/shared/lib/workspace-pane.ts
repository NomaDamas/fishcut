import { createContext, useContext } from "react";

/** Native dialogs and global controls follow the visibility of the workspace pane that owns them. */
export const WorkspacePaneVisible = createContext(true);
export const useWorkspacePaneVisible = () => useContext(WorkspacePaneVisible);
