import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.hourly("materialise repeat schedules", { minuteUTC: 5 }, internal.repeats.materialiseAll, {});
crons.daily("prune old sync ops", { hourUTC: 3, minuteUTC: 0 }, internal.sync.pruneSyncOps, {});
crons.hourly("check Gmail for new money mail", { minuteUTC: 20 }, internal.gmail.syncAll, {});
crons.daily("prune old tombstones", { hourUTC: 3, minuteUTC: 20 }, internal.sync.pruneTombstones, {});
crons.daily("prune resolved Gmail drafts", { hourUTC: 3, minuteUTC: 10 }, internal.sync.pruneDrafts, {});
crons.daily("prune old usage sessions", { hourUTC: 3, minuteUTC: 30 }, internal.usage.pruneSessions, {});
crons.daily("prune old access log rows", { hourUTC: 3, minuteUTC: 35 }, internal.accessLog.prune, {});
crons.daily("delete photos no entry holds", { hourUTC: 3, minuteUTC: 50 }, internal.files.sweepUnused, {});
crons.daily("delete uploads nobody claimed", { hourUTC: 3, minuteUTC: 55 }, internal.files.sweepUnclaimed, {});
// weekly, not daily: a count reads every document of every user, which was a large part of the database I/O; "Refresh now" counts on demand
crons.weekly("count each user's data for the superadmin dashboard", { dayOfWeek: "monday", hourUTC: 3, minuteUTC: 40 }, internal.admin.refreshStats, {});
export default crons;
