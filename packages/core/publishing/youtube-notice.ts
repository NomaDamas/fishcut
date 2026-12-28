// YouTube API Services Terms 9.1. Keep the desktop terms link and the upload
// warning together, using the actual action label for each client.
export const YOUTUBE_TERMS_URL = "https://www.youtube.com/t/terms";
/** Fishcut's own privacy policy on the web. */
export const FISHCUT_PRIVACY_URL = {
	ko: "https://fishcut.nomadamas.org/privacy/",
	en: "https://fishcut.nomadamas.org/en/privacy/",
} as const;

export function youtubeUploadNotice(action: string, language: string) {
	return language === "ko"
		? {
				before: `‘${action}’를 누르면 이 영상이 커뮤니티 가이드를 포함한 `,
				link: "YouTube 서비스 약관",
				after:
					"을 준수함을 확인합니다. 다른 사람의 저작권이나 사생활을 침해하지 마세요.",
			}
		: {
				before: `By choosing “${action}”, you certify that your video complies with the `,
				link: "YouTube Terms of Service",
				after:
					", including the YouTube Community Guidelines. Respect the copyright and privacy rights of others.",
			};
}

const cli = youtubeUploadNotice("publish upload", "en");
export const YOUTUBE_CLI_NOTICE = `${cli.before}${cli.link} (${YOUTUBE_TERMS_URL})${cli.after}`;

// What the person agrees to when they start using YouTube API Services from the CLI (Developer Policies III.A.2): before
// the address of a connection, and after the YouTube Data API key is saved. The screens word it in shared/ui/YoutubeTerms.
const agreement = `you agree to the YouTube Terms of Service (${YOUTUBE_TERMS_URL}) and the Fishcut privacy policy (${FISHCUT_PRIVACY_URL.en}).`;
export const YOUTUBE_CLI_CONSENT = `By connecting, ${agreement}`;
export const YOUTUBE_CLI_KEY_CONSENT = `By using the YouTube Data API with this key, ${agreement}`;
