import { createAvatar } from '@dicebear/core';
import * as openPeeps from '@dicebear/open-peeps';

// Keep default portraits friendly and easy to read at discussion-list size.
const portrait = {
  face: [
    'smile', 'calm', 'cheeky', 'cute', 'driven', 'eatingHappy', 'explaining',
    'eyesClosed', 'lovingGrin1', 'lovingGrin2', 'serious', 'smileBig', 'smileLOL', 'smileTeethGap',
  ],
  maskProbability: 0,
  backgroundColor: ['c7e5ff', 'ffdfc0', 'd2f4e7', 'eadfff', 'fbd9e6', 'ffe7aa', 'd6e2ff'],
};

// Stable per account, even after a name change. Generated entirely in this browser.
const defaults = new Map();
export function seedAvatar(id) {
  const seed = 'OsWiiGo/' + String(id);
  if (!defaults.has(seed)) {
    if (defaults.size >= 512) defaults.delete(defaults.keys().next().value);
    defaults.set(seed, createAvatar(openPeeps, { ...portrait, seed }).toDataUri());
  }
  return defaults.get(seed);
}
