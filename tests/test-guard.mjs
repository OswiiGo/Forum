// Route tests isolate account handling. The real challenge flow is tested separately.
import { fail } from '../server/security.mjs';
export const testGuard = {
  begin: () => ({
    success() {},
    failure() {},
    fail() {
      fail(401, 'invalid_credentials', 'Incorrect email or password.');
    },
  }),
};
