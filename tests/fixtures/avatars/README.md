# Profile photo fixtures

Small JPEG files for the tests of profile photos. They were made once by
`make-fixtures.cjs` in this directory and are committed as they came out:

```
node tests/fixtures/avatars/make-fixtures.cjs
```

Chromium, through the globally installed Playwright library, draws a head-and-shoulders
silhouette on a gradient, with a little grain, on a canvas of the given size and encodes
it with `canvas.toDataURL('image/jpeg', 0.86)`, the way the app's crop screen does. Its
output has a JFIF segment (APP0) and a colour profile (APP2), nothing else.

| file | size | what it is for |
|---|---|---|
| `clean-256.jpg` | 256 × 256 | a photo the server accepts, as the crop screen makes it |
| `clean-256-amber.jpg`, `clean-256-pine.jpg` | 256 × 256 | the same in other colours, for the demo data (`scripts/seed-dev.mjs`) |
| `exif-256.jpg` | 256 × 256 | `clean-256.jpg` with an Exif segment (APP1) spliced in after the JFIF one, holding a GPS position (41° 52′ N, 87° 37′ W), as a phone would: refused |
| `progressive-256.jpg` | 256 × 256 | `clean-256.jpg` re-encoded as a progressive JPEG by ImageMagick (`convert -interlace JPEG -strip`): accepted |
| `wide-320x256.jpg` | 320 × 256 | not square: refused |
| `tiny-32.jpg` | 32 × 32 | smaller than the 64 pixels a photo needs: refused |
| `large-600.jpg` | 600 × 600 | wider than the 512 pixels a photo may have: refused |

Files that are not JPEGs at all (PNG, GIF, WebP, SVG, HTML, random bytes) are built by
the tests themselves.
