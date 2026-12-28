import {
	AnalysisIcon,
	HomeIcon,
	MetricsIcon,
	ReferencesIcon,
	VideosIcon,
} from "@/shared/ui";
import type { WorkspaceView } from "../model/views.ts";

/** One line icon per view, in the Mac's sidebar and in a phone's. */
export const VIEW_ICONS: Record<WorkspaceView, typeof HomeIcon> = {
	home: HomeIcon,
	videos: VideosIcon,
	references: ReferencesIcon,
	analysis: AnalysisIcon,
	metrics: MetricsIcon,
};
