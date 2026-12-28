// The YouTube terms line (#1243, YouTube API Services Developer Policies III.A.1 and III.A.2): the YouTube Terms of
// Service, the Google Privacy Policy and Fishcut's own policy, shown where the person starts using YouTube API Services:
// next to 연결 in the 게시 settings and in the editor's 게시 panel, and next to the YouTube Data API key. `connect` and
// `key` word it as the agreement the person makes by going on; `policy` is the line inside the policy itself.
import { GOOGLE_PRIVACY_URL, YOUTUBE_TERMS_URL } from "@/shared/lib/legal.ts";
import { inEnglish, tr } from "@/shared/lib/page-language.ts";
import { showSettingsSection } from "@/shared/lib/settings-nav.ts";
import s from "./YoutubeTerms.module.css";

export function ExternalLink({
	href,
	children,
}: {
	href: string;
	children: string;
}) {
	return (
		<a href={href} target="_blank" rel="noreferrer">
			{children}
		</a>
	);
}

export function YoutubeTerms({
	kind,
	...rest
}: {
	kind: "connect" | "key" | "policy";
	"data-testid"?: string;
}) {
	const terms = (
		<ExternalLink href={YOUTUBE_TERMS_URL}>
			{tr("YouTube 서비스 약관", "YouTube Terms of Service")}
		</ExternalLink>
	);
	const google = (
		<ExternalLink href={GOOGLE_PRIVACY_URL}>
			{tr("Google 개인정보처리방침", "Google Privacy Policy")}
		</ExternalLink>
	);
	const policy = (
		<button
			type="button"
			className={s.policy}
			onClick={() => showSettingsSection("about")}
		>
			{tr("Fishcut 개인정보 처리방침", "Fishcut privacy policy")}
		</button>
	);
	return (
		<p className={`dim setting-note youtube-terms ${s.terms}`} {...rest}>
			{inEnglish() ? (
				<>
					{kind === "connect"
						? "Connecting YouTube uses YouTube API Services and means you agree to the "
						: kind === "key"
							? "Using the YouTube Data API with this key means you agree to the "
							: "Using YouTube features means agreeing to the "}
					{terms}
					{kind === "policy" ? null : <> and the {policy}</>}. The {google}{" "}
					covers the information Google handles.
				</>
			) : (
				<>
					{kind === "connect"
						? "YouTube를 연결하면 YouTube API Services를 쓰게 되며 "
						: kind === "key"
							? "이 키로 YouTube Data API를 쓰면 "
							: "Fishcut의 YouTube 기능에는 "}
					{terms}
					{kind === "policy" ? (
						"이 적용됩니다. "
					) : (
						<>과 {policy}에 동의하는 것입니다. </>
					)}
					Google이 다루는 정보에는 {google}이 적용됩니다.
				</>
			)}
		</p>
	);
}
