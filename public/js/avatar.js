// A member's circle, drawn the same way wherever one appears: their profile photo when
// they have one, otherwise their initial exactly as it has always looked.

import { el, icon, initialOf } from './dom.js';

/**
 * Builds a member's circle. `className` is the circle's own class ('avatar',
 * 'pod-avatar', 'rank-mini'), which sets its size, colours and ring; the rest of
 * `props` are attributes as for `el`. `extra` (such as the podium's rank badge) goes
 * in after the photo, so it stays on top of it.
 *
 * The initial is always there underneath: it shows while the photo loads, and if the
 * photo cannot be loaded (taken down meanwhile, say) the photo is removed and the circle
 * is the initial circle again. `avatar_url` is used exactly as the API gives it.
 */
export function avatar(person, { className = 'avatar', loading = null, ...props } = {}, ...extra) {
  const circle = el('span', { class: className, ...props }, initialOf(person.name));
  if (person.avatar_url) {
    const photo = el('img', { class: 'avatar-photo', src: person.avatar_url, alt: '', draggable: 'false', loading });
    photo.addEventListener('error', () => {
      photo.remove();
      circle.classList.remove('has-photo');
    }, { once: true });
    circle.classList.add('has-photo');
    circle.append(photo);
  }
  circle.append(...extra);
  return circle;
}

/** The small camera that marks a circle as the button for adding or changing the photo. */
export function cameraBadge() {
  return el('span', { class: 'avatar-cam', 'aria-hidden': 'true' }, icon('camera'));
}
