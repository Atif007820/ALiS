import fs from 'node:fs';
import path from 'node:path';
import { URLS } from '../config/urls.js';
import { normalizeTransactionNumber } from './transactionStore.js';

export function normalizeRenewalCertificateNumber(value) {
  const certificateNumber = String(value ?? '').trim();
  if (!/^\d+$/.test(certificateNumber)) {
    throw new Error('HMB Certificate # from the initial Work Queue result must contain digits only.');
  }
  return certificateNumber;
}

function identity(testInfo, env) {
  return {
    runId: env.HMB_FLOW_RUN_ID || '',
    project: testInfo?.project?.name || '',
    repeatIndex: Number(env.HMB_FLOW_REPEAT ?? testInfo?.repeatEachIndex ?? 0),
    baseUrl: URLS.loginUrl,
  };
}

function requireHandoffPath(testInfo, env) {
  const filePath = env.HMB_RENEWAL_CERTIFICATE_PATH;
  const context = identity(testInfo, env);
  if (!filePath || !path.isAbsolute(filePath) || !context.runId || !context.project
    || !Number.isInteger(context.repeatIndex) || context.repeatIndex < 0) {
    throw new Error('Renewal requires a run-scoped Certificate # handoff from the initial Work Queue approval.');
  }
  return { filePath, context };
}

export function saveRenewalCertificateNumber(certificateNumber, transactionNumber, testInfo, { env = process.env } = {}) {
  const { filePath, context } = requireHandoffPath(testInfo, env);
  const record = {
    version: 1,
    ...context,
    initialTransactionNumber: normalizeTransactionNumber(transactionNumber),
    certificateNumber: normalizeRenewalCertificateNumber(certificateNumber),
    capturedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  return record;
}

export function loadRenewalCertificateNumber(testInfo, { env = process.env } = {}) {
  const { filePath, context } = requireHandoffPath(testInfo, env);
  let record;
  try {
    record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Initial approval did not save a readable Certificate # handoff (${error.code || 'invalid JSON'}).`);
  }
  if (record.version !== 1 || Object.entries(context).some(([key, value]) => record[key] !== value)) {
    throw new Error('Certificate # handoff is stale or belongs to a different run, browser, repeat, or URL.');
  }
  return {
    certificateNumber: normalizeRenewalCertificateNumber(record.certificateNumber),
    initialTransactionNumber: normalizeTransactionNumber(record.initialTransactionNumber),
  };
}
