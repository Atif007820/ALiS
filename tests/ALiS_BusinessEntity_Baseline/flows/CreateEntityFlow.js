import { openBusinessEntityMenu, waitForAppIdle } from './navigation.js';
import {
  clickFirstVisible,
  clickIfVisible,
  ensureUiActionValues,
  runUiActions,
} from '../utils/uiActions.js';
import { baselineConfig } from '../config/baseline.config.js';
import { waitForEntityWorkspace } from './ModifySearchFlow.js';
import { logger } from '../utils/logger.js';
import { assertPageAccess, waitForPageTimeout } from '../utils/pageGuards.js';
import { buildEntityName } from '../utils/randomData.js';

export async function createEntity(page, { businessUnit, entityName, onEntityCheckpoint }) {
  const resolvedEntityName = entityName || await buildEntityName(businessUnit.entityPrefix);
  const actionContext = {
    businessUnit,
    entityName: resolvedEntityName,
  };

  await openBusinessEntityMenu(page, 'New', { businessUnit });
  await selectCreateBusinessUnit(page, businessUnit, resolvedEntityName);
  await waitForAppIdle(page);

  await runUiActions(page, businessUnit.beforeCreateEntityActions || [], actionContext);

  await fillEntityName(page, businessUnit, resolvedEntityName);

  for (const field of businessUnit.createEntityFields) {
    await runUiActions(page, [field], actionContext);
  }

  await runUiActions(page, businessUnit.beforeCreateSaveActions || [], actionContext);
  const stabilizeCreateForm = async () => {
    await waitForAppIdle(page);
    await fillEntityName(page, businessUnit, resolvedEntityName);
    await ensureUiActionValues(
      page,
      [
        ...(businessUnit.createEntityFields || []),
        ...(businessUnit.beforeCreateSaveActions || []),
      ],
      actionContext,
      { attempts: Number(businessUnit.fieldStabilityRetryLimit || 3) },
    );
  };
  const prepareCreateFormForSave = async () => {
    await stabilizeCreateForm();
    await runUiActions(page, businessUnit.finalCreateSaveActions || [], actionContext);

    // ASP.NET popup callbacks can clear parent-form text values when they close.
    // Restore only values that no longer match, after the required detail exists.
    await stabilizeCreateForm();
  };
  await prepareCreateFormForSave();

  await saveCreatedEntity(page, businessUnit, {
    onSaveAttempt: () => onEntityCheckpoint?.({
      entityName: resolvedEntityName,
      searchFallbacks: businessUnit.modifySearchFallbacks || [],
      persistenceUnknown: true,
    }),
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
  onEntityCheckpoint?.({
    entityName: resolvedEntityName,
    searchFallbacks: businessUnit.modifySearchFallbacks || [],
    persistenceUnknown: false,
  });
  await waitForAppIdle(page);
  await assertCreateSaveDidNotShowValidationErrors(page);
  const createdReference = await captureCreatedEntityReference(page, businessUnit, resolvedEntityName);
  onEntityCheckpoint?.({
    ...createdReference,
    searchFallbacks: businessUnit.modifySearchFallbacks || [],
    persistenceUnknown: false,
  });
  const openedFromSuccessPage = businessUnit.preferPostCreateEditLink
    ? await openCreatedProfileFromSuccessPage(page, createdReference.entityName || resolvedEntityName)
    : false;
  const workspaceReady = openedFromSuccessPage || await waitForEntityWorkspace(
    page,
    createdReference.entityName || resolvedEntityName,
    {
      timeout: Math.min(
        baselineConfig.timeouts.postCreateProfileReadyMs || 20_000,
        baselineConfig.timeouts.navigationMs,
      ),
      required: false,
      settle: false,
    },
  );

  if (!workspaceReady && !createdReference.entityId) {
    const diagnostics = await capturePostCreateDiagnostics(page);
    logger.info(`Save did not expose a persisted registration signal. ${diagnostics}`);
  }

  return {
    entityName: createdReference.entityName || resolvedEntityName,
    entityId: createdReference.entityId,
    searchFallbacks: businessUnit.modifySearchFallbacks || [],
    workspaceReady,
    openedFromSuccessPage,
  };
}

async function openCreatedProfileFromSuccessPage(page, entityName) {
  const successPage = await page.evaluate(() => {
    const text = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
    return /Business Entity has been saved successfully/i.test(text)
      || /\/SuccessPage\.aspx/i.test(location.pathname);
  }).catch(() => false);

  if (!successPage) {
    return false;
  }

  const editLink = page.getByRole('link', { name: 'Edit', exact: true }).first();
  if (!await clickIfVisible(editLink)) {
    logger.info('The Save confirmation appeared without its Edit link; follow-up search will be used.');
    return false;
  }

  await waitForAppIdle(page);
  const ready = await waitForEntityWorkspace(page, entityName, {
    timeout: baselineConfig.timeouts.navigationMs,
    required: false,
  });

  if (ready) {
    logger.info(`Opened the saved registration from the confirmation link: ${entityName}`);
  }

  return ready;
}

async function capturePostCreateDiagnostics(page) {
  return page.evaluate(() => {
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const visible = (element) => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && rect.width > 0
        && rect.height > 0;
    };
    const texts = Array.from(document.querySelectorAll(
      '[role="alert"], .alert, .validation-summary-errors, .field-validation-error, .error, .message, .toast, h1, h2, h3',
    ))
      .filter(visible)
      .map((element) => clean(element.textContent))
      .filter(Boolean)
      .slice(0, 12);
    const saveVisible = Array.from(document.querySelectorAll('button, a, input[type="submit"]'))
      .filter(visible)
      .some((element) => /^save$/i.test(clean(element.textContent || element.value)));

    return [
      `URL=${location.href}`,
      `title="${clean(document.title)}"`,
      `saveVisible=${saveVisible}`,
      `messages=[${texts.join(' | ')}]`,
    ].join(', ');
  }).catch(() => `URL=${page.url()}, diagnostics unavailable`);
}

async function assertCreateSaveDidNotShowValidationErrors(page) {
  const pageState = await page.evaluate(inspectCreatePage).catch(() => null);

  if (pageState?.status === 'validation') {
    throw new Error(`Registration was not saved. Validation error: ${pageState.message}`);
  }
}

async function selectCreateBusinessUnit(page, businessUnit, entityName) {
  let lastError;

  if (businessUnit.createBusinessUnitActions?.length) {
    try {
      await runUiActions(page, businessUnit.createBusinessUnitActions, {
        businessUnit,
        entityName,
      });
      return;
    } catch (error) {
      lastError = error;
    }
  }

  const optionText = businessUnit.createBusinessUnitOption || businessUnit.name || businessUnit.createBusinessUnitValue;
  const nativeSelect = page.getByLabel('Business Unit').first();

  for (const option of [
    businessUnit.createBusinessUnitValue ? { value: businessUnit.createBusinessUnitValue } : null,
    optionText ? { label: optionText } : null,
  ].filter(Boolean)) {
    try {
      await nativeSelect.selectOption(option, { timeout: baselineConfig.timeouts.actionMs });
      return;
    } catch (error) {
      lastError = error;
    }
  }

  const triggers = [
    page.getByRole('textbox', { name: /-- Choose One --|Business Unit/i }).first(),
    page.locator('.select2-selection').filter({ hasText: /-- Choose One --|Business Unit/i }).first(),
    page.locator('[id*="select2"][id*="container"]').filter({ hasText: /-- Choose One --/i }).first(),
  ];

  for (const trigger of triggers) {
    if (!(await clickIfVisible(trigger))) {
      continue;
    }

    const option = page.getByRole('option', { name: optionText, exact: true }).first()
      .or(page.getByRole('option', { name: optionText }).first())
      .or(page.getByText(optionText, { exact: true }).first());

    if (await clickIfVisible(option)) {
      return;
    }
  }

  throw lastError || new Error(`Could not select create Business Unit "${optionText}".`);
}

async function fillEntityName(page, businessUnit, entityName) {
  await assertPageAccess(page, 'filling the create name');
  const fieldSelectors = businessUnit.createEntityNameSelectors || [];

  for (const selector of fieldSelectors) {
    const field = page.locator(selector).first();
    if (await fillIfVisible(field, entityName)) {
      return;
    }
  }

  const fieldNames = businessUnit.createEntityNameFieldNames?.length
    ? businessUnit.createEntityNameFieldNames
    : ['Entity Name (Legal Name)'];

  for (const fieldName of fieldNames) {
    const textbox = page.getByRole('textbox', { name: fieldName }).first();
    if (await fillIfVisible(textbox, entityName)) {
      return;
    }

    const labelledField = page.getByLabel(fieldName).first();
    if (await fillIfVisible(labelledField, entityName)) {
      return;
    }
  }

  throw new Error(`Could not find the create name field. Tried: ${fieldNames.join(', ')}`);
}

export async function saveCreatedEntity(page, businessUnit, {
  repairForm,
  recoverValidation,
  onSaveAttempt,
} = {}) {
  const saveNames = businessUnit.createSaveNames?.length ? businessUnit.createSaveNames : ['Save'];
  const candidates = saveNames.flatMap((name) => [
    (currentPage) => currentPage.getByRole('button', { name, exact: true }).first(),
    (currentPage) => currentPage.getByRole('link', { name, exact: true }).first(),
  ]);
  const attempts = Math.max(1, Number(businessUnit.createSaveAttempts || 3));
  const validationRetryLimit = Math.max(1, Number(businessUnit.validationRetryLimit || attempts));
  const validationRetries = { count: 0 };
  let lastState = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    lastState = await readCreateSaveState(page);
    if (lastState.status === 'saved') {
      return;
    }
    if (lastState.status === 'access-denied') {
      throw new Error(`ALiS denied access while saving the registration. ${lastState.message}`);
    }

    onSaveAttempt?.();
    const clicked = await clickFirstVisible(page, candidates)
      || await clickCreateSaveControlByDom(page, saveNames);

    if (!clicked) {
      lastState = await waitForCreateSaveOutcome(page);
      if (lastState.status === 'saved') {
        return;
      }
      if (lastState.status === 'access-denied') {
        throw new Error(`ALiS denied access after Save. ${lastState.message}`);
      }
      if (lastState.status === 'validation') {
        if (await recoverCreateValidation(lastState.message, attempt, attempts, {
          repairForm,
          recoverValidation,
          validationRetries,
          validationRetryLimit,
        })) {
          continue;
        }
      }

      throw new Error(
        `Could not find the Save control. Tried: ${saveNames.join(', ')}. ${lastState.message}`,
      );
    }

    await waitForAppIdle(page);
    lastState = await waitForCreateSaveOutcome(page);

    if (lastState.status === 'saved') {
      return;
    }
    if (lastState.status === 'access-denied') {
      throw new Error(`ALiS denied access after Save. ${lastState.message}`);
    }

    if (lastState.status === 'validation') {
      if (await recoverCreateValidation(lastState.message, attempt, attempts, {
        repairForm,
        recoverValidation,
        validationRetries,
        validationRetryLimit,
      })) {
        continue;
      }
    }

    if (attempt < attempts) {
      logger.info(
        `Create Save remained on the editable form after attempt ${attempt}; retrying the same Save action.`,
      );
      await waitForPageTimeout(page, 500, 'retrying ignored create Save action');
    }
  }

  throw new Error(
    `Save did not reach a persisted registration after ${attempts} attempts. ${lastState?.message || ''}`.trim(),
  );
}

async function recoverCreateValidation(message, attempt, attempts, {
  repairForm,
  recoverValidation,
  validationRetries,
  validationRetryLimit,
} = {}) {
  if (validationRetries && validationRetries.count >= validationRetryLimit) {
    throw new Error(`Registration was not saved after ${validationRetryLimit} validation recovery attempt(s). Validation error: ${message}`);
  }
  if (validationRetries) validationRetries.count += 1;

  const recovered = attempt < attempts && recoverValidation
    ? await recoverValidation(message)
    : false;

  if (recovered) {
    return true;
  }

  if (attempt < attempts && repairForm && isRecoverableRequiredFieldValidation(message)) {
    logger.warn(
      `Create Save reported required fields after a dynamic refresh on attempt ${attempt}; restoring the configured form values and retrying.`,
    );
    await repairForm();
    return true;
  }

  throw new Error(`Registration was not saved. Validation error: ${message}`);
}

async function clickCreateSaveControlByDom(page, saveNames) {
  return page.evaluate((names) => {
    const wanted = new Set(names.map(normalize));
    const candidates = Array.from(document.querySelectorAll(
      'button, a, input[type="submit"], input[type="button"], input[type="image"], [role="button"]',
    ));
    const target = candidates.find((element) => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const labels = [
        element.innerText,
        element.textContent,
        element.value,
        element.getAttribute('aria-label'),
        element.getAttribute('title'),
        element.getAttribute('alt'),
        element.id,
        element.name,
      ].map(normalize);

      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number(style.opacity) !== 0
        && rect.width > 0
        && rect.height > 0
        && !element.disabled
        && labels.some((label) => wanted.has(label));
    });

    if (!target) {
      return false;
    }

    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    target.click();
    return true;

    function normalize(value) {
      return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
    }
  }, saveNames).catch(() => false);
}

function isRecoverableRequiredFieldValidation(message) {
  return /\bis a required field\b|\bare required\b/i.test(String(message || ''));
}

function findCreateValidationRecoveryRule(rules = [], message = '') {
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

async function waitForCreateSaveOutcome(page, requestedTimeoutMs) {
  const timeoutMs = requestedTimeoutMs
    ?? baselineConfig.timeouts.postCreateProfileReadyMs
    ?? 20_000;
  const deadline = Date.now() + timeoutMs;
  let latestState = { status: 'pending', message: '' };

  while (Date.now() <= deadline) {
    latestState = await readCreateSaveState(page);

    if (latestState.status !== 'pending') {
      return latestState;
    }

    await waitForPageTimeout(page, 250, 'waiting for create Save outcome');
  }

  return latestState;
}

async function readCreateSaveState(page) {
  return page.evaluate(inspectCreatePage).catch(() => ({
    status: 'pending',
    message: `URL=${page.url()}, page state unavailable`,
  }));
}

function inspectCreatePage() {
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const visible = (element) => {
    if (!element) return false;
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none'
      && style.visibility !== 'hidden'
      && Number(style.opacity) !== 0
      && rect.width > 0
      && rect.height > 0;
  };
  const bodyTextRaw = String(document.body?.innerText || '');
  const bodyText = clean(bodyTextRaw);
  const path = location.pathname;

  if (/\bAccess Denied\b|You do not have permissions to access this functionality/i.test(bodyText)) {
    return { status: 'access-denied', message: `URL=${location.href}` };
  }

  const saved = (
    /\/SuccessPage\.aspx$/i.test(path)
    || /Business Entity has been saved successfully/i.test(bodyText)
    || (
      /\bModify Business Entity\b/i.test(bodyText)
      && /\bReturn to Search\b/i.test(bodyText)
    )
  );
  if (saved) return { status: 'saved', message: `Saved page: ${path}` };

  const validationMessages = [];
  const validationItems = document.querySelectorAll(
    '[role="alert"] li, .alert li, .validation-summary-errors li, .field-validation-error, [data-valmsg-for]',
  );
  for (const item of validationItems) {
    if (!visible(item)) continue;
    const message = clean(item.innerText || item.textContent);
    if (message && !/^Fields marked with asterisk|^Please review following errors/i.test(message)) {
      validationMessages.push(message);
    }
  }

  if (!validationMessages.length) {
    const summaries = document.querySelectorAll('[role="alert"], .alert, .validation-summary-errors');
    for (const summary of summaries) {
      if (!visible(summary)) continue;
      const message = clean(summary.innerText || summary.textContent)
        .replace(/^Please review following errors and correct them\.?\s*/i, '')
        .trim();
      if (message && !/^Fields marked with asterisk/i.test(message)) validationMessages.push(message);
    }
  }

  if (!validationMessages.length) {
    const validationLine = /\bis a required field\.?$|^Please (?:enter|select|provide)[^.]*\.$/i;
    validationMessages.push(...bodyTextRaw.split(/\r?\n/).map(clean).filter((line) => validationLine.test(line)));
  }

  const uniqueValidationMessages = [...new Set(validationMessages)];
  if (uniqueValidationMessages.length) {
    return { status: 'validation', message: uniqueValidationMessages.join(' | ') };
  }

  const stillCreateForm = /\bNew Business Entity\b/i.test(bodyText);
  const saveVisible = Array.from(document.querySelectorAll('button, a, input[type="submit"]'))
    .filter(visible)
    .some((element) => /^save$/i.test(clean(element.textContent || element.value)));

  return {
    status: 'pending',
    message: `URL=${location.href}, stillCreateForm=${stillCreateForm}, saveVisible=${saveVisible}`,
  };
}

async function fillIfVisible(locator, value) {
  try {
    await locator.waitFor({ state: 'visible', timeout: 10_000 });
    await locator.fill(value);
    return true;
  } catch {
    return false;
  }
}

async function captureCreatedEntityReference(page, businessUnit, entityName) {
  await page.waitForFunction(() => {
    const text = document.body?.innerText || '';
    return /(?:^|\n)\s*(?:Entity|Licensee)\s+I[Dd]\s*:?\s*(?:\n|\s)+\d+/i.test(text);
  }, null, {
    timeout: baselineConfig.timeouts.postCreateProfileReadyMs || 6_000,
  }).catch(() => {});

  const savedEntityName = await readCreatedEntityName(page, businessUnit);
  const entityId = await readCreatedEntityId(page);

  return {
    entityName: savedEntityName || entityName,
    entityId,
  };
}

async function readCreatedEntityName(page, businessUnit) {
  const fieldSelectors = businessUnit.createEntityNameSelectors || [];

  for (const selector of fieldSelectors) {
    const value = await readInputValue(page.locator(selector).first());
    if (value) {
      return value;
    }
  }

  const fieldNames = businessUnit.createEntityNameFieldNames?.length
    ? businessUnit.createEntityNameFieldNames
    : ['Entity Name (Legal Name)'];

  for (const fieldName of fieldNames) {
    const value = await readInputValue(page.getByRole('textbox', { name: fieldName }).first())
      || await readInputValue(page.getByLabel(fieldName).first());

    if (value) {
      return value;
    }
  }

  return page.evaluate(() => {
    const text = String(document.body?.innerText || '').replace(/\r/g, '');
    const match = text.match(/(?:^|\n)\s*Name\s*:\s*([^\n]+)/i);
    return String(match?.[1] || '').trim();
  }).catch(() => '');
}

async function readInputValue(locator) {
  try {
    if ((await locator.count()) === 0) {
      return '';
    }

    const value = await locator.inputValue({ timeout: 1_000 });
    return String(value || '').trim();
  } catch {
    return '';
  }
}

async function readCreatedEntityId(page) {
  return page.evaluate(() => {
    const lines = String(document.body?.innerText || '')
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    for (let index = 0; index < lines.length; index += 1) {
      if (/^(?:Entity|Licensee)\s+I[Dd]$/i.test(lines[index]) && /^\d+$/.test(lines[index + 1] || '')) {
        return lines[index + 1];
      }
    }

    const joined = lines.join('\n');
    const lineMatch = joined.match(/(?:^|\n)(?:Entity|Licensee)\s+I[Dd]\s*\n\s*(\d+)/i);
    if (lineMatch) {
      return lineMatch[1];
    }

    const inlineMatch = joined.match(/(?:Entity|Licensee)\s+I[Dd]\s*:?\s+(\d+)/i);
    return inlineMatch?.[1] || '';
  }).catch(() => '');
}
