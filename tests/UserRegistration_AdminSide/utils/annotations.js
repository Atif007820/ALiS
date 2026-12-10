const siteReportNames = {
  LNI: 'LNI - Washington State Department of Labor & Industries',
  TXOCA: 'Judicial Branch Certification Commission',
  NJ: 'New Jersey Department of Health',
  DPBH: 'Nevada Division of Public and Behavioral Health',
  NVRCP: 'State of Nevada Radiation Control Program',
  SAPTA: 'Behavioral Health Certifications for Excellence in Nevada',
  TXFSC: 'Forensic Science Commission',
};

export function addRegistrationAnnotations(testInfo, { site, product, url, recordName } = {}) {
  add(testInfo, 'Site', siteReportName(site));
  add(testInfo, 'Site Key', site?.key);
  add(testInfo, 'Login URL', url?.loginUrl);
  if (url?.configuredLoginUrl && url.configuredLoginUrl !== url.loginUrl) {
    add(testInfo, 'Configured Login URL', url.configuredLoginUrl);
  }
  add(testInfo, 'URL Version', url?.urlVersion);
  add(testInfo, 'Version Source', url?.versionSource);
  add(testInfo, 'Product', product?.name);
  add(testInfo, 'Product Key', product?.key);
  add(testInfo, 'Name', recordName);
}

function siteReportName(site) {
  const key = String(site?.key || '').trim().toUpperCase();
  return siteReportNames[key] || site?.name;
}

function add(testInfo, type, description) {
  if (description === undefined || description === null || String(description).trim() === '') return;
  const value = String(description);
  if (testInfo.annotations.some((item) => item.type === type && item.description === value)) return;
  testInfo.annotations.push({ type, description: value });
}
