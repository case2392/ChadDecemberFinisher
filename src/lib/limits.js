// How many requests one network address may make in a window before it is asked to wait.
//
// These guard against a script hammering the site, not against people: a whole team can
// share one address (an office or event Wi-Fi, or a mobile carrier that puts thousands of
// phones behind a handful of addresses), and they will all join in the same hour when the
// link goes out. So the join and sign-in limits sit far above anything a team does.
// Guessing a PIN is stopped per account, by the lockout in src/auth.js, not here.
// A profile photo is the one large thing anyone can store, so uploads have a limit of
// their own; a person changes theirs a handful of times at most.

export const RATE_LIMITS = {
  join: { max: 200, windowSeconds: 3600 },
  login: { max: 300, windowSeconds: 15 * 60 },
  admin_login: { max: 10, windowSeconds: 15 * 60 },
  avatar: { max: 100, windowSeconds: 3600 },
};
