// What anyone can see without signing in: the challenge state and public profiles.

import { hasSessionCookie } from '../auth.js';
import { notFound, ok } from '../http.js';
import { uploadLimits } from '../lib/uploads.js';
import { buildChallenge, buildFeed, buildLeaderboard, buildStats, daysByDate, publicProfile, streakContext } from '../lib/views.js';
import { parseSettings, publicSettings, settingsQuery } from '../settings.js';
import { activeActivitiesQuery, publicUserQuery, publicUsersQuery, recentCheckinsQuery, userCheckinsQuery } from '../store.js';

const RECENT_CHECKINS = 20;

export async function getState(ctx) {
  // One round trip, and no scan of the check-ins table: standings come from the
  // aggregate columns on users, the feed from the newest few rows via the updated_at index.
  const [settingsResult, activitiesResult, usersResult, recentResult] = await ctx.db.batch([
    settingsQuery(ctx.db),
    activeActivitiesQuery(ctx.db),
    publicUsersQuery(ctx.db),
    recentCheckinsQuery(ctx.db, RECENT_CHECKINS),
  ]);
  const settings = parseSettings(settingsResult.results);
  const activities = activitiesResult.results;
  const users = usersResult.results;
  const challenge = buildChallenge(settings, activities, ctx.now);

  return ok({
    server_time: ctx.nowIso,
    settings: publicSettings(settings),
    phase: challenge.phase,
    activities,
    scoring: challenge.scoring,
    stats: buildStats(users, challenge.phase.today),
    leaderboard: buildLeaderboard(users, challenge),
    feed: buildFeed(recentResult.results, users, activities, settings),
    upload_limits: uploadLimits(),
    // Whether each session cookie came with the request (not whether it is still valid),
    // so a page can skip asking "who am I?" when the answer could only be a 401.
    session_hint: { participant: hasSessionCookie(ctx, 'user'), organizer: hasSessionCookie(ctx, 'admin') },
  });
}

export async function getProfile(ctx, { id }) {
  const [settingsResult, userResult, checkins] = await ctx.db.batch([
    settingsQuery(ctx.db),
    publicUserQuery(ctx.db, id),
    userCheckinsQuery(ctx.db, id),
  ]);
  const user = userResult.results[0];
  if (!user) throw notFound("We couldn't find that participant.");
  const settings = parseSettings(settingsResult.results);
  return ok({
    user: publicProfile(user, streakContext(settings, ctx.now)),
    days: daysByDate(checkins.results, settings),
  });
}
