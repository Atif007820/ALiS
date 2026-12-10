import { sites } from '../config/sites.js';
import { normalizeSiteKey } from '../config/urls.js';

export function resolveRunMatrix({ site = 'ALL', product = 'ALL' } = {}) {
  const requestedSite = normalizeSiteKey(site || 'ALL');
  const siteEntries = requestedSite === 'ALL'
    ? Object.values(sites)
    : sites[requestedSite] ? [sites[requestedSite]] : [];

  if (!siteEntries.length) {
    throw new Error(`Unknown site "${site}". Available sites: ${Object.keys(sites).join(', ')}.`);
  }

  const requestedProducts = String(product || 'ALL').trim().toUpperCase() === 'ALL'
    ? null
    : String(product).split(',').map((key) => key.trim().toUpperCase()).filter(Boolean);
  const selectedProductKeys = requestedProducts
    ? new Set(requestedProducts.map((requestedKey) => canonicalProductKey(requestedKey, siteEntries)))
    : null;
  const combinations = siteEntries.flatMap((siteEntry) => {
    if (!requestedProducts) {
      return siteEntry.products.map((productEntry) => ({ site: siteEntry, product: productEntry }));
    }
    return siteEntry.products
      .filter((productEntry) => selectedProductKeys.has(productEntry.key.toUpperCase()))
      .map((productEntry) => ({ site: siteEntry, product: productEntry }));
  });

  if (!combinations.length) {
    throw new Error(`No products matched site "${site}" and product selection "${product}".`);
  }

  if (requestedProducts) {
    const matched = new Set(combinations.map(({ product: item }) => item.key.toUpperCase()));
    const missing = [...selectedProductKeys].filter((key) => !matched.has(key));
    if (missing.length) {
      throw new Error(`Unknown product(s) for the selected site(s): ${missing.join(', ')}.`);
    }
  }

  return combinations;
}

function canonicalProductKey(requestedKey, siteEntries) {
  for (const siteEntry of siteEntries) {
    const match = siteEntry.products.find((productEntry) => (
      productEntry.key.toUpperCase() === requestedKey
      || (productEntry.aliases || []).some((alias) => String(alias).trim().toUpperCase() === requestedKey)
    ));
    if (match) return match.key.toUpperCase();
  }
  return requestedKey;
}
