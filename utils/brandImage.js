/**
 * Shared default brand image for ARYAN-X ULTRA (used by .menu and .repo when
 * no owner-custom image is set).
 *
 * Downloads the image once and caches it under data/ (a loader SKIP_DIR, so
 * it survives re-syncs/restarts the same way utils/ffmpegRuntime.js caches
 * its binary). Fail-open: any network error just means callers fall back to
 * their own next option, never a crash.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const axios = require('axios');

const BRAND_IMAGE_URL = 'https://files.teddytech.store/f/3dff61ed-4b51-4725-b8e3-1eaa92b594fb.png';
const CACHE_DIR = path.join(__dirname, '..', 'data', 'brand');
const CACHE_FILE = path.join(CACHE_DIR, 'default-image.png');
const FETCH_TIMEOUT_MS = 15_000;

let inFlight = null;

/**
 * Resolve the default brand image as a Buffer. Returns null (never throws)
 * if it isn't cached yet and can't be downloaded right now.
 */
async function getBrandImageBuffer() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const cached = await fs.promises.readFile(CACHE_FILE);
      if (cached && cached.length) return cached;
    }
  } catch (_) { /* fall through to download */ }

  if (!inFlight) {
    inFlight = (async () => {
      try {
        const response = await axios.get(BRAND_IMAGE_URL, {
          responseType: 'arraybuffer',
          timeout: FETCH_TIMEOUT_MS,
          headers: { 'User-Agent': 'ARYAN-X-ULTRA-Brand-Image' },
        });
        const buffer = Buffer.from(response.data);
        if (!buffer.length) return null;
        try {
          await fs.promises.mkdir(CACHE_DIR, { recursive: true });
          await fs.promises.writeFile(CACHE_FILE, buffer);
        } catch (_) { /* cache write is best-effort */ }
        return buffer;
      } catch (_) {
        return null;
      } finally {
        inFlight = null;
      }
    })();
  }

  return inFlight;
}

module.exports = { getBrandImageBuffer, BRAND_IMAGE_URL };
