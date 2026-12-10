import { openIndividualProfileMenu, waitForAppIdle } from './navigation.js';
import { ensureUiActionValues, runUiActions } from '../utils/uiActions.js';
import { baselineConfig } from '../config/baseline.config.js';
import { logger } from '../utils/logger.js';
import { waitForPageTimeout } from '../utils/pageGuards.js';
import { waitForProfileWorkspace } from './ModifySearchFlow.js';

export function classifyCreateSaveState(bodyText, path, saveVisible = false, validationMessage = '') {
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const normalizedBodyText = clean(bodyText);
  const normalizedPath = clean(path);
  const saved = (
    /\/SuccessPage\.aspx/i.test(normalizedPath)
    || /Individual Profile has been saved successfully/i.test(normalizedBodyText)
    || /Individual has been saved successfully/i.test(normalizedBodyText)
    || /saved successfully/i.test(normalizedBodyText)
    || /return to search/i.test(normalizedBodyText)
    || (
      /\b(?:Modify|View)?\s*Individual\b/i.test(normalizedBodyText)
      && /\bReturn to Search\b/i.test(normalizedBodyText)
    )
  );

  if (saved) {
    return { status: 'saved', message: `Saved page: ${normalizedPath}` };
  }

  if (/License\/Credential information details/i.test(normalizedBodyText)) {
    return { status: 'validation', message: 'License/Credential information details' };
  }

  if (clean(validationMessage)) {
    return { status: 'validation', message: clean(validationMessage) };
  }

  const validationPatterns = [
    /Please review following errors and correct them\.?\s*(.*?)(?:Application Details|Mailing Address|$)/i,
    /(The following field contains invalid characters:[^.]*\.?)/i,
    /(Provided (?:API#?|SSN) already exists[^.]*\.?)/i,
    /(?:^|\s)((?:[A-Za-z][A-Za-z0-9 #/().'-]*\s+)?is a required field\.?)/i,
    /(?:^|\s)(Please (?:enter|select|provide)[^.]*\.)/i,
  ];

  for (const pattern of validationPatterns) {
    const match = normalizedBodyText.match(pattern);
    const message = clean(match?.[1] || '');
    if (message && !/^Fields marked with asterisk/i.test(message)) {
      return { status: 'validation', message };
    }
  }

  const stillCreateForm = /\bNew Individual\b/i.test(normalizedBodyText);

  return {
    status: 'pending',
    message: `URL=${normalizedPath}, stillCreateForm=${stillCreateForm}, saveVisible=${saveVisible}`,
  };
}

export async function createProfile(page, { businessUnit, onProfileCheckpoint }) {
  const profileReference = {
    firstName: businessUnit.firstName,
    lastName: businessUnit.lastName,
    fullName: businessUnit.fullName,
    entityName: businessUnit.fullName,
    profileName: { firstName: businessUnit.firstName, lastName: businessUnit.lastName },
  };
  const actionContext = {
    businessUnit,
    firstName: businessUnit.firstName,
    lastName: businessUnit.lastName,
    fullName: businessUnit.fullName,
    entityName: businessUnit.entityName,
  };

  await openIndividualProfileMenu(page, 'New', { businessUnit });
  await waitForAppIdle(page);
  await runUiActions(page, businessUnit.createProfileActions || [], actionContext);
  await waitForAppIdle(page);

  await runUiActions(page, businessUnit.profileFields || [], actionContext);
  const stabilizeCreateForm = async () => {
    await waitForAppIdle(page);
    await ensureUiActionValues(page, businessUnit.profileFields || [], actionContext, {
      attempts: Number(businessUnit.fieldStabilityRetryLimit || 3),
    });
  };
  const prepareCreateFormForSave = async () => {
    await stabilizeCreateForm();
    await runUiActions(page, businessUnit.finalCreateSaveActions || [], actionContext);

    // The popup callback can re-render the parent form and clear text values.
    // Restore any values it changed only after the credential is attached.
    await stabilizeCreateForm();
  };

  await prepareCreateFormForSave();

  await saveCreatedProfile(page, {
    retryLimit: businessUnit.profileSaveAttempts,
    validationRetryLimit: businessUnit.validationRetryLimit,
    onSaveAttempt: () => onProfileCheckpoint?.({ ...profileReference, persistenceUnknown: true }),
    repairForm: prepareCreateFormForSave,
    recoverValidation: async (message) => {
      const recoveryRule = findCreateValidationRecoveryRule(
        businessUnit.createValidationRecoveryRules,
        message,
      );

      if (!recoveryRule) {
        return false;
      }

      logger.warn(
        `Create Save reported "${message}" after a dynamic refresh; rebuilding the required detail and retrying.`,
      );
      await stabilizeCreateForm();
      await runUiActions(page, recoveryRule.actions || [], actionContext);
      await stabilizeCreateForm();
      return true;
    },
  });

  onProfileCheckpoint?.({ ...profileReference, persistenceUnknown: false });

  await waitForAppIdle(page);

  const workspaceReady = await waitForProfileWorkspace(page, businessUnit.fullName, {
    timeout: Math.min(
      baselineConfig.timeouts.postCreateProfileReadyMs || 20_000,
      baselineConfig.timeouts.navigationMs,
    ),
    required: false,
    settle: false,
  });

  return {
    firstName: businessUnit.firstName,
    lastName: businessUnit.lastName,
    fullName: businessUnit.fullName,
    entityName: businessUnit.fullName,
    profileName: {
      firstName: businessUnit.firstName,
      lastName: businessUnit.lastName,
    },
    workspaceReady,
  };
}

export const createEntity = createProfile;

export async function saveCreatedProfile(page, {
  retryLimit,
  validationRetryLimit,
  repairForm,
  recoverValidation,
  onSaveAttempt,
} = {}) {
  const attempts = Math.max(1, Number(retryLimit || 6));
  const maxValidationRetries = Math.max(1, Number(validationRetryLimit || attempts));
  let validationRetries = 0;
  let lastState = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    lastState = await readCreateSaveState(page);

    if (lastState.status === 'saved') {
      return;
    }

    if (lastState.status === 'validation') {
      if (validationRetries >= maxValidationRetries) {
        throw new Error(`Registration was not saved after ${maxValidationRetries} validation recovery attempt(s). Validation error: ${lastState.message}`);
      }
      validationRetries += 1;
      const recovered = attempt < attempts && recoverValidation
        ? await recoverValidation(lastState.message)
        : false;

      if (recovered) {
        continue;
      }

      if (attempt < attempts && repairForm && isRecoverableRequiredFieldValidation(lastState.message)) {
        logger.warn(
          `Save reported required fields on attempt ${attempt}; restoring configured values and retrying.`,
        );
        await repairForm();
        continue;
      }
      throw new Error(`Registration was not saved. Validation error: ${lastState.message}`);
    }

    onSaveAttempt?.();
    const clicked = await clickSave(page);
    if (!clicked) {
      if (lastState.status === 'pending' && /Saved page:/i.test(lastState.message)) {
        return;
      }
      throw new Error('Could not find the Save control.');
    }

    await waitForAppIdle(page);
    lastState = await waitForCreateSaveResult(page);

    if (lastState.status === 'saved') {
      return;
    }

    if (lastState.status === 'validation') {
      if (validationRetries >= maxValidationRetries) {
        throw new Error(`Registration was not saved after ${maxValidationRetries} validation recovery attempt(s). Validation error: ${lastState.message}`);
      }
      validationRetries += 1;
      const recovered = attempt < attempts && recoverValidation
        ? await recoverValidation(lastState.message)
        : false;

      if (recovered) {
        continue;
      }

      if (attempt < attempts && repairForm && isRecoverableRequiredFieldValidation(lastState.message)) {
        logger.warn(
          `Save reported required fields after a dynamic refresh on attempt ${attempt}; restoring configured values and retrying.`,
        );
        await repairForm();
        continue;
      }

      throw new Error(`Registration was not saved. Validation error: ${lastState.message}`);
    }

    throw new Error(`Save persistence could not be confirmed; refusing to submit Save again. ${lastState.message}`);
  }

  throw new Error(
    `Save did not reach a persisted registration after ${attempts} attempts. ${lastState?.message || ''}`.trim(),
  );
}

async function waitForCreateSaveResult(page) {
  const deadline = Date.now() + baselineConfig.timeouts.navigationMs;
  let state;
  do {
    state = await readCreateSaveState(page);
    if (state.status !== 'pending') return state;
    await waitForPageTimeout(page, 250, 'confirming Save persistence');
  } while (Date.now() < deadline);
  return state;
}

async function clickSave(page) {
  const timeoutMs = baselineConfig.timeouts.actionMs || 15_000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    for (const candidate of saveLocators(page)) {
      if (await clickIfVisible(candidate)) {
        return true;
      }
    }

    if (await clickSaveByDom(page)) {
      return true;
    }

    await waitForPageTimeout(page, 300, 'waiting for the Save control');
    await waitForAppIdle(page).catch(() => {});
  }

  return false;
}

function saveLocators(page) {
  return [
    page.getByRole('link', { name: 'Save', exact: true }).first(),
    page.getByRole('button', { name: 'Save', exact: true }).first(),
    page.getByRole('link', { name: /^Save\b/i }).first(),
    page.getByRole('button', { name: /^Save\b/i }).first(),
    page.locator([
      'input[type="submit"][value*="Save" i]',
      'input[type="button"][value*="Save" i]',
      'input[type="image"][alt*="Save" i]',
      'a[title*="Save" i]',
      'button[title*="Save" i]',
      '[role="button"][aria-label*="Save" i]',
      '[role="link"][aria-label*="Save" i]',
      '[id*="Save" i]',
      '[name*="Save" i]',
    ].join(',')).first(),
    page.locator('a:has-text("Save"), button:has-text("Save")').first(),
  ];
}

async function clickSaveByDom(page) {
  try {
    return await page.evaluate(() => {
      function isVisible(element) {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none'
          && style.visibility !== 'hidden'
          && rect.width > 0
          && rect.height > 0;
      }

      function labelFor(element) {
        return [
          element.textContent,
          element.value,
          element.getAttribute('aria-label'),
          element.getAttribute('title'),
          element.getAttribute('alt'),
          element.getAttribute('id'),
          element.getAttribute('name'),
        ]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      }

      function scoreSaveControl(element) {
        const label = labelFor(element);
        const normalized = label.toLowerCase();
        if (!normalized.includes('save')) {
          return 0;
        }

        if (/\b(search|cancel|reset|delete)\b/i.test(label) && !/^save\b/i.test(label)) {
          return 0;
        }

        let score = 1;
        if (/^save$/i.test(label)) score += 30;
        if (/^save\b/i.test(label)) score += 20;
        if (element.matches('input[type="submit"], input[type="button"], button, a')) score += 5;
        if (element.id && /save/i.test(element.id)) score += 3;
        if (element.name && /save/i.test(element.name)) score += 3;
        return score;
      }

      const controls = Array.from(document.querySelectorAll([
        'a',
        'button',
        'input[type="submit"]',
        'input[type="button"]',
        'input[type="image"]',
        '[role="button"]',
        '[role="link"]',
      ].join(',')))
        .filter(isVisible)
        .map((element) => ({ element, score: scoreSaveControl(element) }))
        .filter((candidate) => candidate.score > 0)
        .sort((left, right) => right.score - left.score);

      const target = controls[0]?.element;
      if (!target) {
        return false;
      }

      target.scrollIntoView({ block: 'center', inline: 'center' });
      target.click();
      return true;
    });
  } catch {
    return false;
  }
}

async function readCreateSaveState(page) {
  try {
    const state = await page.evaluate(() => {
      function isVisible(element) {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none'
          && style.visibility !== 'hidden'
          && rect.width > 0
          && rect.height > 0;
      }

      function labelFor(element) {
        return [
          element.textContent,
          element.value,
          element.getAttribute('aria-label'),
          element.getAttribute('title'),
          element.getAttribute('alt'),
          element.getAttribute('id'),
          element.getAttribute('name'),
        ]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      }

      const bodyText = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
      const path = location.pathname;
      const saveVisible = Array.from(document.querySelectorAll([
        'button',
        'a',
        'input[type="submit"]',
        'input[type="button"]',
        'input[type="image"]',
        '[role="button"]',
        '[role="link"]',
      ].join(',')))
        .filter(isVisible)
        .some((element) => /^save\b/i.test(labelFor(element)));

      const validationMessage = Array.from(document.querySelectorAll(
        '[id$="_pnlMessage"], [data-valsummary], .validation-summary-errors, [role="alert"]',
      )).filter(isVisible).map((element) => element.innerText || '')
        .join(' ').replace(/\s+/g, ' ').trim();

      return { bodyText, path, saveVisible, validationMessage };
    });

    return classifyCreateSaveState(state.bodyText, state.path, state.saveVisible, state.validationMessage);
  } catch {
    const fallbackState = await readCreateSaveStateWithLocators(page);
    if (fallbackState) {
      return fallbackState;
    }

    return {
      status: 'pending',
      message: `URL=${page.url()}, page state unavailable`,
    };
  }
}

async function readCreateSaveStateWithLocators(page) {
  try {
    if (await page.getByText(/License\/Credential information details/i).first().isVisible({ timeout: 1_000 }).catch(() => false)) {
      return { status: 'validation', message: 'License/Credential information details' };
    }

    if (await page.getByText(/saved successfully|Return to Search/i).first().isVisible({ timeout: 1_000 }).catch(() => false)) {
      return { status: 'saved', message: `Saved page: ${page.url()}` };
    }

    const saveVisible = await page.getByRole('button', { name: /^Save\b/i }).first().isVisible({ timeout: 500 }).catch(() => false)
      || await page.getByRole('link', { name: /^Save\b/i }).first().isVisible({ timeout: 500 }).catch(() => false)
      || await page.locator('input[type="submit"][value*="Save" i], input[type="button"][value*="Save" i]').first().isVisible({ timeout: 500 }).catch(() => false);

    return {
      status: 'pending',
      message: `URL=${page.url()}, page state unavailable, saveVisible=${saveVisible}`,
    };
  } catch {
    return null;
  }
}

function isRecoverableRequiredFieldValidation(message) {
  return /\bis a required field\b|\bare required\b|License\/Credential information details/i.test(String(message || ''));
}

export function findCreateValidationRecoveryRule(rules = [], message = '') {
  const validationMessage = String(message || '');

  return rules.find((rule) => {
    const pattern = rule?.messagePattern;
    if (!pattern) {
      return false;
    }

    if (pattern instanceof RegExp) {
      pattern.lastIndex = 0;
      return pattern.test(validationMessage);
    }

    return validationMessage.toLowerCase().includes(String(pattern).toLowerCase());
  });
}

async function clickIfVisible(locator) {
  try {
    if ((await locator.count()) === 0 || !(await locator.isVisible())) {
      return false;
    }

    await locator.click();
    return true;
  } catch {
    return false;
  }
}
