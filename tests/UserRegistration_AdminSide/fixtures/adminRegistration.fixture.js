import { test as base } from '@playwright/test';
import { siteRegistry } from '../registry/siteRegistry.js';

export const test = base.extend({
  adminRegistration: async ({ page }, use, testInfo) => {
    await use({
      run: async (combination) => siteRegistry
        .createStrategy(combination, { page, testInfo })
        .register(),
    });
  },
});
