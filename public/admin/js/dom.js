// Building DOM without innerHTML: every string passed as a child becomes a text node,
// so names, emails, goals and activity labels can never be read as markup.

const SVG_NS = 'http://www.w3.org/2000/svg';

function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

function applyProp(node, key, value) {
  if (value === null || value === undefined || value === false) return;
  if (key === 'class') node.className = value;
  else if (key === 'dataset') Object.assign(node.dataset, value);
  else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
  else if (value === true) node.setAttribute(key, '');
  else node.setAttribute(key, value);
}

/**
 * Creates an element. `props` are attributes, except `class`, `dataset`, `value`
 * (set as a property once the children exist, so it also works for <select>) and
 * `onEvent` listeners. Children may be nodes, strings, numbers, arrays or nothing.
 */
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  const { value, ...rest } = props ?? {};
  for (const [key, propValue] of Object.entries(rest)) applyProp(node, key, propValue);
  appendChildren(node, children);
  if (value !== undefined && value !== null) node.value = value;
  return node;
}

/** Replaces everything inside `node` with `children`. */
export function fill(node, ...children) {
  node.replaceChildren();
  appendChildren(node, children);
  return node;
}

// Stroke icons on a 24 px grid. Each entry is one or more path definitions.
const ICONS = {
  alert: ['M12 4.5L3 20h18L12 4.5z', 'M12 10.5v4.5', 'M12 17.6v.2'],
  archive: ['M3.5 5h17v4h-17z', 'M5.5 9v10.5h13V9', 'M10 13h4'],
  arrow: ['M4 12h15', 'M13 6l6 6-6 6'],
  bell: ['M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2z', 'M10 20.5a2 2 0 0 0 4 0'],
  bellOff: ['M6 16.5V11a6 6 0 0 1 9.2-5.1', 'M18 10.5v6l1.5 2h-15', 'M10 20.5a2 2 0 0 0 4 0', 'M4 4l16 16'],
  calendar: ['M4.5 6h15v14h-15z', 'M4.5 10.5h15', 'M8.5 3.5v4', 'M15.5 3.5v4'],
  check: ['M5 12.6l4.6 4.6L19 7.6'],
  copy: ['M9 9h11v11H9z', 'M5.5 15H4V4h11v1.5'],
  down: ['M12 5v14', 'M6 13l6 6 6-6'],
  download: ['M12 4v11', 'M7.5 10.5L12 15l4.5-4.5', 'M5 20h14'],
  external: ['M14 4.5h5.5V10', 'M19.5 4.5l-9 9', 'M18 14v5.5H4.5V6H10'],
  flame: ['M12.6 1.6c.5 3.7-1.5 5.9-3.4 8C7.6 11.5 6 13.5 6 16.2 6 19.6 8.7 22.2 12 22.2s6-2.6 6-6c0-2.8-1.4-5-2.8-6.6-.2 1.4-.9 2.4-2 3 .6-3.6.3-7.6-.6-11z'],
  key: ['M8 11.5a4 4 0 1 0 0 8a4 4 0 0 0 0-8z', 'M11 12.5l9-9', 'M16.5 7l3 3', 'M14 9.5l2 2'],
  lock: ['M6 11h12v9.5H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  pencil: ['M4.5 19.5h4L19.5 8.5l-4-4L4.5 15.5v4z', 'M13.5 6.5l4 4'],
  plus: ['M12 5v14', 'M5 12h14'],
  refresh: ['M19.5 11a7.5 7.5 0 0 0-13.8-3', 'M5 4v4.2h4.2', 'M4.5 13a7.5 7.5 0 0 0 13.8 3', 'M19 20v-4.2h-4.2'],
  restore: ['M4.5 9.5H14a5 5 0 0 1 0 10H8.5', 'M8.5 5.5l-4 4 4 4'],
  search: ['M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13z', 'M15.5 15.5l5 5'],
  signout: ['M10 4.5H5v15h5', 'M15 8l4 4-4 4', 'M19 12H9.5'],
  trash: ['M4.5 7h15', 'M9.5 7V4.5h5V7', 'M6.5 7l.9 13h9.2l.9-13', 'M10 11v5.5', 'M14 11v5.5'],
  up: ['M12 19V5', 'M6 11l6-6 6 6'],
  x: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'],
};

/** A decorative inline SVG icon that takes the current text colour. */
export function icon(name, className = 'ic') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const definition of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', definition);
    svg.append(path);
  }
  return svg;
}
