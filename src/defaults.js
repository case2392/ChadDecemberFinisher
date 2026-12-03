// What a brand-new database is seeded with. This is the only place the organizer's
// default copy and activity list live: everything else (the Worker, the tests, the
// seed script) reads them from here or from /api/state.

const WHY_PARAGRAPHS = [
  'As a Team, our confidence is not based on what we tell ourselves, but rather on the stack of undeniable proof that we are who we say we are. We outwork our self doubt! As Brent Harris always says "Fortis Pergo - Finish Strong". This challenge embodies something that would make him proud. The holidays and the end of the year always give you 100 excuses not to be better. This challenge is about pushing through them.',
  "It's a solo mission, joined together by a community of Winners, Overcomers and flat out Good People: The Transformation Team.",
  'Be better, and pass it on.',
];

/** Every setting and its default. `admin_password_hash` is private and never leaves the server. */
export const DEFAULT_SETTINGS = {
  title: 'December Finisher',
  subtitle: '2026',
  eyebrow: 'The Transformation Team',
  tagline: 'Join anytime. Finish strong.',
  why_text: WHY_PARAGRAPHS.join('\n\n'),
  start_date: '2026-12-01',
  end_date: '2026-12-31',
  kickoff_time: '15:00',
  checkin_open_time: '15:00',
  timezone: 'America/Chicago',
  grace_days: 1,
  registration_open: true,
  join_code: '',
  announcement: '',
  // What first, second and third place on the final leaderboard win. An empty one is not shown.
  prize_1: 'Custom Branded December Finisher Hoodie',
  prize_2: '$50 off Breakthrough Ticket',
  prize_3: '$50 off Breakthrough Ticket',
  max_participants: 500,
  admin_password_hash: null,
};

/** Points a new activity is worth when the organizer doesn't say otherwise. */
export const DEFAULT_POINTS = { daily: 1, weekly: 3, monthly: 5 };

const DEFAULT_LABELS = {
  daily: [
    'Do something that makes you nervous',
    'Say a positive affirmation about yourself',
    'Hold the door open for someone',
    'Meditate for 10 mins (sit in silence and listen, pray, or think)',
    'Listen to 2 audios',
    'Read for 15 mins',
    'Share your story (Prospect or Customer)',
    "Don't hit snooze",
    'Tell someone you love them, and why',
    'Do 50 pushups or 50 air squats',
  ],
  weekly: [
    'Check in via FaceTime with a family member or old friend',
    'Write a journal entry with your thoughts from the day',
    'Offer to help someone',
    'Go on a run (any distance, but one that pushes you!)',
    'Watch the sunrise, or sunset',
    'Post in QC an encouragement to a Crossline',
  ],
  monthly: [
    'Make 10 goals for 2027 for you and your family',
    'Send your Upline an assessment of your 2026 (good, bad, what can change etc.)',
  ],
};

/**
 * The automatic notification a database starts with, once: the evening reminder for
 * members who have not checked in yet. `time` is local time in the challenge timezone.
 */
export const DEFAULT_PUSH_SCHEDULE = {
  time: '19:00',
  audience: 'not_checked_in',
  message: "{first_name}, you haven't checked in today. Tap to log your activities.",
};

/** The organizer's activity list in seeding order: `{ tier, label, points, sort }`. */
export const DEFAULT_ACTIVITIES = Object.entries(DEFAULT_LABELS).flatMap(([tier, labels]) =>
  labels.map((label, index) => ({ tier, label, points: DEFAULT_POINTS[tier], sort: index + 1 })));
