import { availableSiteKeys, sites } from '../config/sites.js';
import { normalizeSiteKey, resolveSiteUrl, validateGlobalVersionOverride } from '../config/urls.js';
import runSettings from '../config/runSettings.json' with { type: 'json' };
import { resolveRunMatrix } from '../utils/runMatrix.js';
import { resolveBusinessEntityRunData, resolveIndividualProfileRunData, generateEntityName } from '../utils/randomData.js';
import { registeredStrategyKinds, supportsProductKind } from '../registry/siteRegistry.js';

const combinations = resolveRunMatrix({ site: 'ALL', product: 'ALL' });
validateGlobalVersionOverride(runSettings.globalVersionOverride);
validateRunSettings();

for (const siteKey of availableSiteKeys()) {
  const site = sites[siteKey];
  if (site.key !== siteKey) throw new Error(`Site key mismatch for "${siteKey}".`);
  if (!Array.isArray(site.products) || site.products.length === 0) {
    throw new Error(`${siteKey} must define at least one product mapping.`);
  }
  if (!registeredStrategyKinds.includes(site.strategy)) {
    throw new Error(`${siteKey} references unregistered strategy "${site.strategy}".`);
  }

  const url = resolveSiteUrl(site.urlKey || site.key);
  if (!url.loginUrl || !url.loginUrl.startsWith('http')) throw new Error(`${siteKey} resolved to an invalid login URL.`);

  const productKeys = new Set();
  const productSelectors = new Set();
  for (const product of site.products) {
    const normalizedKey = String(product.key || '').trim().toUpperCase();
    if (!normalizedKey || productKeys.has(normalizedKey)) {
      throw new Error(`${siteKey} has a missing or duplicate product key "${product.key || ''}".`);
    }
    productKeys.add(normalizedKey);
    const aliases = product.aliases ?? [];
    if (!Array.isArray(aliases) || aliases.some((alias) => typeof alias !== 'string' || !alias.trim())) {
      throw new Error(`${siteKey}/${product.key} aliases must be an array of non-empty strings.`);
    }
    for (const selector of [product.key, ...aliases]) {
      const normalizedSelector = selector.trim().toUpperCase();
      if (productSelectors.has(normalizedSelector)) {
        throw new Error(`${siteKey} has a duplicate product key or alias "${selector}".`);
      }
      productSelectors.add(normalizedSelector);
    }
  }
}

for (const { site, product } of combinations) {
  const expectedUrlKey = normalizeSiteKey(site.urlKey || site.key);
  if (!['entity', 'profile'].includes(product.kind)) {
    throw new Error(`${site.key}/${product.key} has unsupported product kind "${product.kind}".`);
  }
  if (!supportsProductKind(site.strategy, product.kind)) {
    throw new Error(`${site.key}/${product.key} uses a product kind unsupported by strategy "${site.strategy}".`);
  }
  if (!product.sourceBusinessUnit) {
    throw new Error(`${site.key}/${product.key} has no source product mapping.`);
  }

  if (product.kind === 'profile') {
    const profileData = resolveIndividualProfileRunData(product.sourceBusinessUnit);
    if (!profileData.firstName || !profileData.lastName || normalizeSiteKey(profileData.urlKey) !== expectedUrlKey) {
      throw new Error(`${site.key}/${product.key} did not resolve its name data and site mapping.`);
    }
  } else {
    const businessUnit = resolveBusinessEntityRunData(product.sourceBusinessUnit);
    if (!businessUnit.id || normalizeSiteKey(businessUnit.urlKey) !== expectedUrlKey) {
      throw new Error(`${site.key}/${product.key} maps to an incomplete source BU "${product.sourceBusinessUnit}".`);
    }
    const isCraneProduct = String(product.sourceBusinessUnit).trim().toUpperCase() === 'CRN';
    if (isCraneProduct && typeof product.runDataFactory !== 'function') {
      throw new Error(`${site.key}/${product.key} must define a runDataFactory for CRN form data.`);
    }
    if (product.runDataFactory !== undefined) {
      if (typeof product.runDataFactory !== 'function') {
        throw new Error(`${site.key}/${product.key} runDataFactory must be a function.`);
      }
      const productData = product.runDataFactory();
      if (!Array.isArray(productData?.beforeCreateEntityActions)
          || !Array.isArray(productData?.createEntityFields)) {
        throw new Error(`${site.key}/${product.key} runDataFactory must return beforeCreateEntityActions and createEntityFields arrays.`);
      }
      if (isCraneProduct) validateCraneProductData(site.key, product.key, productData);
    }
    if (!await generateEntityName(product.entityPrefix || product.key)) {
      throw new Error(`${site.key}/${product.key} did not generate a name.`);
    }
  }
}

if (!combinations.length) {
  throw new Error('No site/product mappings are configured.');
}

console.log(`Registration configuration validated: ${combinations.length} site/product mappings, source mappings, strategy references, runtime settings and URLs.`);

function validateRunSettings() {
  for (const key of [
    'testTimeoutMs', 'expectTimeoutMs', 'actionTimeoutMs', 'navigationTimeoutMs',
    'retryLimit', 'profileRetryLimit', 'validationRetryLimit', 'formStabilityRetryLimit',
  ]) {
    if (!Number.isSafeInteger(runSettings[key]) || runSettings[key] < 1) {
      throw new Error(`config/runSettings.json > ${key} must be a positive whole number.`);
    }
  }
  if (!Number.isSafeInteger(runSettings.retries) || runSettings.retries < 0) {
    throw new Error('config/runSettings.json > retries must be a non-negative whole number.');
  }
  for (const key of ['openPlaywrightReport', 'openExcelReport', 'headless', 'maximizeWindow']) {
    if (typeof runSettings[key] !== 'boolean') {
      throw new Error(`config/runSettings.json > ${key} must be true or false.`);
    }
  }
  for (const key of ['workers', 'parallelWorkers', 'ciWorkers']) {
    if (!Number.isSafeInteger(runSettings[key]) || runSettings[key] < 1) {
      throw new Error(`config/runSettings.json > ${key} must be a positive whole number.`);
    }
  }
  if (runSettings.defaultProject !== 'chromium') {
    throw new Error('config/runSettings.json > defaultProject must match a configured browser project.');
  }
  if (typeof runSettings.fullyParallel !== 'boolean') {
    throw new Error('config/runSettings.json > fullyParallel must be true or false.');
  }
  if (!Number.isFinite(runSettings.slowMo) || runSettings.slowMo < 0) {
    throw new Error('config/runSettings.json > slowMo must be a non-negative number.');
  }
  if (!['off', 'on', 'retain-on-failure', 'on-first-retry'].includes(runSettings.video)) {
    throw new Error('config/runSettings.json > video must be a supported Playwright video mode.');
  }
  if (!['debug', 'info', 'warn', 'error'].includes(runSettings.logLevel)) {
    throw new Error('config/runSettings.json > logLevel must be debug, info, warn, or error.');
  }
}

function validateCraneProductData(siteKey, productKey, productData) {
  const hasPrimaryContactRadio = productData.beforeCreateEntityActions.some((action) => action.type === 'radio');
  const hasTextbox = (name) => productData.createEntityFields.some(
    (action) => action.type === 'textbox' && action.name === name && String(action.value || '').trim(),
  );
  const hasContactPhone = productData.createEntityFields.some(
    (action) => action.type === 'locatorFill' && action.selector === '#txtPhone' && String(action.value || '').trim(),
  );
  const missing = [
    !hasPrimaryContactRadio && 'product type radio selection',
    !hasTextbox('First Name') && 'Primary Contact First Name',
    !hasTextbox('Last Name') && 'Primary Contact Last Name',
    !hasTextbox('Email') && 'Primary Contact Email',
    !hasContactPhone && 'Primary Contact Phone (#txtPhone)',
  ].filter(Boolean);

  if (missing.length) {
    throw new Error(`${siteKey}/${productKey} is missing required CRN create actions: ${missing.join(', ')}.`);
  }
}
