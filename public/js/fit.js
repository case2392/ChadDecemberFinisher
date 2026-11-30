// Sizes a headline so that its widest line just fits the box it sits in.

const MEASURE_SIZE_PX = 100;

function contentWidth(box) {
  const style = getComputedStyle(box);
  return box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}

/**
 * Sets the CSS variable --fit-size on `node` (its stylesheet rule must use it as the
 * font size and keep its lines from wrapping). The size is the largest that fits inside
 * the parent, within `minSize`…`maxSize` pixels. Returns `{ size, fits }`; `fits` is
 * false when even the smallest size is too wide. Returns null while the node is not laid out.
 */
export function fitText(node, { minSize, maxSize }) {
  const room = node.parentElement ? contentWidth(node.parentElement) : 0;
  if (room <= 0) return null;
  node.style.setProperty('--fit-size', `${MEASURE_SIZE_PX}px`);
  node.style.width = 'max-content';
  node.style.maxWidth = 'none';
  const natural = node.getBoundingClientRect().width;
  node.style.width = '';
  node.style.maxWidth = '';

  const widest = Math.floor((room / natural) * MEASURE_SIZE_PX * 10) / 10;
  const size = Math.max(minSize, Math.min(maxSize, widest));
  node.style.setProperty('--fit-size', `${size}px`);
  return { size, fits: widest >= minSize };
}

/**
 * Runs `fit` whenever `watched` changes size and once the web fonts have loaded (text
 * measured in a fallback font would be sized wrongly). Returns a function that stops watching.
 */
export function refitOnResize(watched, fit) {
  const observer = new ResizeObserver(fit);
  observer.observe(watched);
  document.fonts.ready.then(fit);
  return () => observer.disconnect();
}
