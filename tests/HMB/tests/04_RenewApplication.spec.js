import { test } from '../fixtures/hmb.fixture.js';
import { addApplicationAnnotations } from '../utils/annotations.js';
import { loadRenewalCertificateNumber } from '../utils/renewalCertificateStore.js';
import { loadLoginApplyUser } from '../utils/userStore.js';
import { saveApplicationTransaction } from '../utils/transactionStore.js';

test('HMB - Generate Renewal Notification and Apply for Renewal', async ({ renewalPage }, testInfo) => {
  const { user } = await test.step(
    'Load HMB applicant for renewal',
    () => loadLoginApplyUser(testInfo),
  );
  const certificate = await test.step(
    'Load Certificate # captured from initial Work Queue approval',
    () => loadRenewalCertificateNumber(testInfo),
  );
  const application = await renewalPage.renew(user, {
    certificateNumber: certificate.certificateNumber,
    step: (name, action) => test.step(name, action),
  });

  addApplicationAnnotations(testInfo, application, user);
  testInfo.annotations.push({ type: 'Application Type', description: 'HMB Renewal' });
  testInfo.annotations.push({ type: 'Certificate Number', description: application.certificateNumber });
  testInfo.annotations.push({ type: 'Initial Transaction Number', description: certificate.initialTransactionNumber });
  console.log(`HMB Renewal Transaction Number: ${application.transactionNumber}`);
  saveApplicationTransaction(application, user, testInfo);
});
