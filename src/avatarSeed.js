// Unknown authors share the anonymous seed. Keep long IDs as strings.
export function seedAvatar(id) {
  const value = String(id);
  const seed = /^[0-9]{1,128}$/.test(value) ? value : '0';
  return `/avatars/dice-thumb/${seed}.png`;
}
