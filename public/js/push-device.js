// What this device can do about notifications, decided from what the browser says about
// itself. Pure functions of plain values (the user agent, touch points, flags), so they
// can be tried with any phone's user agent outside a browser.
//
// The states:
// - "ready": notifications can be turned on here, now. On an iPhone or iPad that is only
//   the case in the app added to the Home Screen and opened from there (iOS 16.4 and later).
// - "ios-home-screen": an iPhone or iPad in Safari (or another browser that can add a page
//   to the Home Screen): reminders work once the page is on the Home Screen.
// - "ios-in-app": the browser inside another app (Instagram, Facebook, Messenger, Gmail,
//   LinkedIn and the like), which cannot add a page to the Home Screen; Safari can.
// - "ios-too-old": an iPhone or iPad before iOS 16.4, which has no Web Push at all.
// - "denied": the person told this browser not to show notifications from the site.
// - "unsupported": anything else that has no way to receive them.

/** The first iOS version with Web Push for Home Screen apps. */
const IOS_PUSH_SINCE = [16, 4];

/**
 * Apps whose built-in browser announces itself in the user agent. Safari, and the
 * browsers that can add a page to the Home Screen, all end theirs with "Safari/";
 * a plain web view inside an app does not, which catches the apps not named here.
 */
const IN_APP_BROWSERS = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Messenger|LinkedInApp|GSA\/|Gmail|Twitter|Snapchat|Pinterest|TikTok|musical_ly|BytedanceWebview|MicroMessenger|\bLine\//i;

/**
 * "iPhone" or "iPad" for an Apple phone or tablet, otherwise null. An iPad asks for
 * desktop sites by default and then calls itself a Mac; only its touch screen gives it away.
 */
export function appleDevice(userAgent, maxTouchPoints = 0) {
  if (/iPad/.test(userAgent)) return 'iPad';
  if (/iPhone|iPod/.test(userAgent)) return 'iPhone';
  if (/Macintosh/.test(userAgent) && maxTouchPoints > 1) return 'iPad';
  return null;
}

/**
 * The iOS version as [major, minor], or null when the user agent does not say. A phone
 * gives it as "OS 17_4"; an iPad in desktop mode only gives Safari's "Version/17.4".
 */
export function iosVersion(userAgent) {
  const match = /\bOS (\d+)[_.](\d+)/.exec(userAgent) ?? /\bVersion\/(\d+)\.(\d+)/.exec(userAgent);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function isBefore([major, minor], [sinceMajor, sinceMinor]) {
  return major < sinceMajor || (major === sinceMajor && minor < sinceMinor);
}

/** True for the built-in browser of another app, as opposed to Safari or a browser of its own. */
export function isInAppBrowser(userAgent) {
  return IN_APP_BROWSERS.test(userAgent) || !/Safari\//.test(userAgent);
}

/**
 * The state of this device (see the top of the file). `standalone` is true when the page
 * runs as an app from the Home Screen; `serviceWorker`, `pushManager` and `notification`
 * say whether the browser has those; `permission` is Notification.permission.
 */
export function deviceState({
  userAgent = '',
  maxTouchPoints = 0,
  standalone = false,
  serviceWorker = false,
  pushManager = false,
  notification = false,
  permission = 'default',
} = {}) {
  const canPush = serviceWorker && pushManager && notification;
  if (appleDevice(userAgent, maxTouchPoints)) {
    const version = iosVersion(userAgent);
    if (version && isBefore(version, IOS_PUSH_SINCE)) return 'ios-too-old';
    if (standalone) {
      if (!canPush) return 'unsupported';
      return permission === 'denied' ? 'denied' : 'ready';
    }
    return isInAppBrowser(userAgent) ? 'ios-in-app' : 'ios-home-screen';
  }
  if (!canPush) return 'unsupported';
  return permission === 'denied' ? 'denied' : 'ready';
}

/** Where the "allow notifications" setting lives: 'ios', 'android' or 'desktop'. */
export function settingsPlatform(userAgent, maxTouchPoints = 0) {
  if (appleDevice(userAgent, maxTouchPoints)) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  return 'desktop';
}

/** The states in which the one-time question about reminders is worth asking. */
export const PROMPTABLE_STATES = new Set(['ready', 'ios-home-screen', 'ios-in-app']);
