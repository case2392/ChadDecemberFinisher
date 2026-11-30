// What a brand-new database is seeded with.

/** Every setting and its default. `admin_password_hash` is private and never leaves the server. */
export const DEFAULT_SETTINGS = {
  title: 'December Finisher',
  subtitle: '2026',
  host_name: '',
  tagline: "Don't wait for January. Finish the year strong.",
  why_text: '',
  start_date: '2026-12-01',
  end_date: '2026-12-31',
  timezone: 'America/Chicago',
  grace_days: 1,
  registration_open: true,
  join_code: '',
  announcement: '',
  max_participants: 500,
  admin_password_hash: null,
};

const DAILY_LABELS = [
  'Move for 30 minutes (run, lift, walk, anything)',
  'Hit your water goal',
  'Up at the first alarm, no snooze',
  'Make your bed',
  'Eat one meal with no junk in it',
  'No fast food or soda today',
  'Stretch or do mobility work for 10 minutes',
  'Read 10 pages',
  'Five quiet minutes: pray, meditate or breathe',
  "Write down three things you're grateful for",
  'Plan tomorrow: write your top three priorities',
  'Get outside for 10 minutes',
  '100 reps of something (push-ups, squats, sit-ups)',
  'End your shower cold',
  'No phone for the first 30 minutes of the day',
  'In bed on time for 7+ hours of sleep',
  'Encourage someone by text, call or in person',
  "Do one thing you've been putting off",
  'Tidy one space for 10 minutes',
  'Learn something for 15 minutes (podcast, course, practice)',
];

const WEEKLY_LABELS = [
  'A long effort: 60+ minutes of training',
  "Try a workout you've never done",
  "Call or meet up with someone you haven't talked to lately",
  'Cook a meal from scratch',
  'A screen-free evening',
  'Do something generous without taking credit',
  'Review what you spent this week',
  'Take a progress photo or log your numbers',
  'Spend an hour on a hobby or creative project',
  'Prep for the week ahead (meals, calendar, gear)',
];

const MONTHLY_LABELS = [
  'Set a personal record or finish a hard physical challenge',
  'Finish a book',
  'Give to a cause: money, time or goods',
  'Write your goals for next year',
  'Build a budget for next year',
  'Declutter and donate a bag of stuff',
  'Write a thank-you note to someone who shaped you',
  'Do something that scares you',
  'Take a full day off social media',
  "Book a check-up you've been putting off (doctor, dentist, eyes)",
];

function tierDefaults(tier, points, labels) {
  return labels.map((label, index) => ({ tier, label, points, sort: index + 1 }));
}

export const DEFAULT_ACTIVITIES = [
  ...tierDefaults('daily', 1, DAILY_LABELS),
  ...tierDefaults('weekly', 3, WEEKLY_LABELS),
  ...tierDefaults('monthly', 5, MONTHLY_LABELS),
];
