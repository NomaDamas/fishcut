// The wait for a conversation (#2619), in the shape of one: the person's words at the end of the line, Pi's answer in lines.
// The dock and a phone's page show the same.
import { Skeleton, SkeletonBlock, SkeletonLine } from "@/shared/ui";

export const SkeletonTalk = () => (
	<Skeleton label="대화 불러오는 중…">
		<SkeletonBlock height={32} width="60%" end />
		<SkeletonLine width="90%" />
		<SkeletonLine width="80%" />
		<SkeletonLine width="50%" />
		<SkeletonBlock height={32} width="45%" end />
		<SkeletonLine width="85%" />
		<SkeletonLine width="65%" />
	</Skeleton>
);
