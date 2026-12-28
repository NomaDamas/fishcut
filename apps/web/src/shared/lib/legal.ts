// The links YouTube API Services Developer Policies III.A.1 and III.A.2 ask an API client to show (#1243): the
// YouTube Terms of Service, the Google Privacy Policy, Fishcut's own policy on the web, and where a person ends
// Fishcut's access to their Google account.
// One place, so the settings rows and the privacy policy page name the same addresses.
export {
	FISHCUT_PRIVACY_URL,
	YOUTUBE_TERMS_URL,
} from "@fishcut/core/publishing/youtube-notice";
export const GOOGLE_PRIVACY_URL = "https://policies.google.com/privacy";
/** Where people write about their data: the address the online privacy policy names (#646). `./fishcut check` allows it in this file only. */
export const PRIVACY_CONTACT = "hello@aidenahn.com";
export const GOOGLE_PERMISSIONS_URL =
	"https://security.google.com/settings/security/permissions";
