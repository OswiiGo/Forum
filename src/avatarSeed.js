import { createAvatar } from '@dicebear/core';
import * as toonHead from '@dicebear/toon-head';

// Stable per account, even after a name change. Generated entirely in this browser.
const defaults = new Map();
export function seedAvatar(id) {
  const seed = 'OsWiiGo/' + String(id);
  if (!defaults.has(seed)) {
    if (defaults.size >= 512) defaults.delete(defaults.keys().next().value);
    defaults.set(seed, createAvatar(toonHead, {
      seed,
      backgroundColor: ['c7e5ff', 'ffdfc0', 'd2f4e7', 'eadfff', 'fbd9e6', 'ffe7aa', 'd6e2ff'],
    }).toDataUri());
  }
  return defaults.get(seed);
}
