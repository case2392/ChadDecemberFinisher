// What anyone can see without signing in: the challenge state, public profiles and
// profile photos.

import { hasSessionCookie } from '../auth.js';
import { notFound, ok } from '../http.js';
import { decodeBase64 } from '../lib/base64.js';
import { etagMatches } from '../lib/static-rules.js';
import {
  activityList, avatarVersions, buildChallenge, buildFeed, buildLeaderboard, buildStats, daysByDate, publicProfile,
  streakContext,
} from '../lib/views.js';
import { parseSettings, publicSettings, settingsQuery } from '../settings.js';
import {
  activeActivitiesQuery, avatarHeadQuery, avatarImageQuery, avatarVersionsQuery, publicUserQuery, publicUsersQuery,
  recentCheckinsQuery, reminderTimesQuery, userAvatarQuery, userCheckinsQuery,
} from '../store.js';

const RECENT_CHECKINS = 20;

export async function getState(ctx) {
  // One round trip, and no scan of the check-ins table: standings come from the
  // aggregate columns on users, the feed from the newest few rows via the updated_at index.
  const [settingsResult, activitiesResult, usersResult, recentResult, avatarsResult, remindersResult] = await ctx.db.batch([
    settingsQuery(ctx.db),
    activeActivitiesQuery(ctx.db),
    publicUsersQuery(ctx.db),
    recentCheckinsQuery(ctx.db, RECENT_CHECKINS),
    avatarVersionsQuery(ctx.db),
    reminderTimesQuery(ctx.db),
  ]);
  const settings = parseSettings(settingsResult.results);
  const activities = activitiesResult.results;
  const users = usersResult.results;
  const challenge = buildChallenge(settings, activities, ctx.now);

  return ok({
    server_time: ctx.nowIso,
    settings: publicSettings(settings),
    phase: challenge.phase,
    activities: activityList(activities),
    scoring: challenge.scoring,
    stats: buildStats(users, challenge.phase.today),
    leaderboard: buildLeaderboard(users, challenge, avatarVersions(avatarsResult.results)),
    feed: buildFeed(recentResult.results, users, activities, settings),
    // Whether each session cookie came with the request (not whether it is still valid),
    // so a page can skip asking "who am I?" when the answer could only be a 401.
    session_hint: { participant: hasSessionCookie(ctx, 'user'), organizer: hasSessionCookie(ctx, 'admin') },
    push: pushState(ctx.push ?? null, remindersResult.results),
  });
}

/**
 * `push` of /api/state: whether this site can send notifications, the public key a
 * browser subscribes with (null when it cannot), and the times of the daily reminders
 * for members who have not checked in, earliest first ("HH:MM", challenge timezone).
 * Off, it is `{ enabled: false, public_key: null, reminder_times: [] }`: no reminder is
 * sent without the keys, so none is announced.
 */
function pushState(config, reminderRows) {
  return {
    enabled: config !== null,
    public_key: config?.publicKey ?? null,
    reminder_times: config === null ? [] : reminderRows.map((row) => row.time),
  };
}

export async function getProfile(ctx, { id }) {
  const [settingsResult, userResult, checkins, avatars] = await ctx.db.batch([
    settingsQuery(ctx.db),
    publicUserQuery(ctx.db, id),
    userCheckinsQuery(ctx.db, id),
    userAvatarQuery(ctx.db, id),
  ]);
  const user = userResult.results[0];
  if (!user) throw notFound("We couldn't find that participant.");
  const settings = parseSettings(settingsResult.results);
  return ok({
    user: publicProfile(user, streakContext(settings, ctx.now), avatarVersions(avatars.results)),
    days: daysByDate(checkins.results, settings),
  });
}

// A photo's address carries its version, and a new photo gets a new version, so the
// address of the current one can be cached for good. Asked for without it, or with an
// older one, the answer is the current photo, to be checked again every time.
const CACHE_FOR_GOOD = 'public, max-age=31536000, immutable';
const CHECK_EVERY_TIME = 'no-cache';

/** The headers of every answer with a photo, a 304 included. */
function avatarHeaders(ctx, id, version) {
  return {
    ETag: `"avatar-${id}-v${version}"`,
    'Cache-Control': ctx.url.searchParams.get('v') === String(version) ? CACHE_FOR_GOOD : CHECK_EVERY_TIME,
    'X-Content-Type-Options': 'nosniff',
    // Opened on its own, the file is a picture and nothing else: no scripts, no requests.
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

const jpegHeaders = (byteLength) => ({ 'Content-Type': 'image/jpeg', 'Content-Length': String(byteLength) });

/**
 * GET and HEAD /api/avatars/:id: a participant's profile photo, public like the
 * leaderboard it is shown on. The photo itself is read only when it is about to be
 * sent; HEAD and a browser checking whether its copy is current (If-None-Match) are
 * answered from the version alone.
 */
export async function getAvatar(ctx, { id }) {
  const missing = () => notFound('This participant has no profile photo.');
  const isHead = ctx.request.method === 'HEAD';
  const ifNoneMatch = ctx.request.headers.get('If-None-Match');
  if (isHead || ifNoneMatch !== null) {
    const head = await avatarHeadQuery(ctx.db, id).first();
    if (!head) throw missing();
    const headers = avatarHeaders(ctx, id, head.version);
    if (etagMatches(ifNoneMatch, headers.ETag)) return new Response(null, { status: 304, headers });
    if (isHead) return new Response(null, { headers: { ...headers, ...jpegHeaders(head.bytes) } });
  }

  const row = await avatarImageQuery(ctx.db, id).first();
  if (!row) throw missing();
  const photo = decodeBase64(row.data);
  return new Response(photo, { headers: { ...avatarHeaders(ctx, id, row.version), ...jpegHeaders(photo.length) } });
}
