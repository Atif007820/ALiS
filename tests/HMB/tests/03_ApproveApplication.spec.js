import { test } from '../fixtures/hmb.fixture.js';
import { TransactionNumber, loadApprovalCredentials } from '../config/approvalTransacNumber.js';
import { addApprovalAnnotations } from '../utils/annotations.js';
import { resolveEntityNames } from '../utils/entityNames.js';
import { saveRenewalCertificateNumber } from '../utils/renewalCertificateStore.js';
import { loadApprovalTransaction } from '../utils/transactionStore.js';
import { findRegisteredEntityNames } from '../utils/userStore.js';

// Avoid retaining the approver login form or privileged application details in artifacts.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('HMB - Approve Application', async ({ approvalPage }, testInfo) => {
  if (process.env.ALIS_ECLIPSE_MODE !== 'debug') test.setTimeout(300000);

  let application;
  let entity;
  let registeredNames;
  let status;
  try {
    application = await test.step('Load HMB transaction number', () =>
      loadApprovalTransaction(testInfo, { standaloneTransactionNumber: TransactionNumber }));

    await test.step('Sign in as approver and open HMB Work Queue', () =>
      approvalPage.openWorkQueue(loadApprovalCredentials()));

    entity = await test.step('Find and open the exact HMB transaction', () =>
      approvalPage.openTransaction(application));
    const renewalCertificateRequired = application.phase === 'initial'
      && Boolean(process.env.HMB_RENEWAL_CERTIFICATE_PATH);
    if (renewalCertificateRequired && !entity.certificateNumber) {
      throw new Error(`Initial transaction ${application.transactionNumber} has no Certificate # in its Work Queue result; renewal cannot continue.`);
    }
    if (application.source === 'standalone') {
      registeredNames = await findRegisteredEntityNames(testInfo.project.name, {
        entityName: entity.legalName || entity.entityName,
      });
    }

    await test.step(application.phase === 'renewal'
      ? 'Randomly complete HMB renewal checklist and approve application'
      : 'Complete HMB checklist and approve application', () =>
      approvalPage.reviewChecklist({ phase: application.phase }));
    status = 'Approved (APR)';
    if (renewalCertificateRequired) {
      saveRenewalCertificateNumber(entity.certificateNumber, application.transactionNumber, testInfo);
      console.log(`HMB Certificate # captured from initial Work Queue: ${entity.certificateNumber}`);
    }
    if (entity.certificateNumber) {
      testInfo.annotations.push({ type: 'Certificate Number', description: entity.certificateNumber });
    }
  } finally {
    const names = resolveEntityNames(resolveEntityNames(entity, application), registeredNames);
    addApprovalAnnotations(testInfo, {
      legalName: names.legalName || application?.entityName || entity?.entityName,
      dbaName: names.dbaName,
      transactionNumber: application?.transactionNumber,
      status,
    });
  }
});
