import { type JobRecord, jobStatusText } from "./daemon.ts";

/** What a running job says it is doing (`doing` until it says something), and how far it is. */
export const jobProgressText = (
	job: JobRecord,
	doing = jobStatusText(job.status),
) => `${job.message ?? doing} ${Math.round(job.progress * 100)}%`;
