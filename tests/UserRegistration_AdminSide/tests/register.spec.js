import { test } from '../fixtures/adminRegistration.fixture.js';
import { resolveRunMatrix } from '../utils/runMatrix.js';

const combinations = resolveRunMatrix({
  site: process.env.REGISTER_SITE || 'ALL',
  product: process.env.REGISTER_PRODUCT || 'ALL',
});

test.describe('AllUserRegistration', () => {
  if (process.env.REGISTER_PARALLEL === 'true') {
    test.describe.configure({ mode: 'parallel' });
  }

  for (const combination of combinations) {
    const { site, product } = combination;
    test(`${site.name} - ${product.name} @${site.key} @${product.key}`, async ({ adminRegistration }) => {
      await adminRegistration.run(combination);
    });
  }
});
