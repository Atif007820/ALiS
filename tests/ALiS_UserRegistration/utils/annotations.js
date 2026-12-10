const siteReportNames = {
  CONV: 'LNI - Washington State Department of Labor & Industries',
  CRANES: 'LNI - Washington State Department of Labor & Industries',
  TXOCA: 'Judicial Branch Certification Commission',
  NJ: 'New Jersey Department of Health',
  DPBH: 'Nevada Division of Public and Behavioral Health',
  NVRCP: 'State of Nevada Radiation Control Program',
  SAPTA: 'Behavioral Health Certifications for Excellence in Nevada',
  TXFSC: 'Forensic Science Commission',
};

export function addRegistrationAnnotations(testInfo, { site, product, user }) {
  pushUnique(testInfo, 'Environment', site.environment.name);
  pushUnique(testInfo, 'Environment Key', site.environment.key);
  pushUnique(testInfo, 'Site', annotationSiteName(site));
  pushUnique(testInfo, 'Site Key', site.key);
  pushUnique(testInfo, 'Login URL', site.loginUrl);
  if (site.configuredLoginUrl && site.configuredLoginUrl !== site.loginUrl) {
    pushUnique(testInfo, 'Configured Login URL', site.configuredLoginUrl);
  }
  pushUnique(testInfo, 'URL Version', site.urlVersion);
  pushUnique(testInfo, 'Version Source', site.versionSource);
  pushUnique(testInfo, 'Product', product.name);
  pushUnique(testInfo, 'Product Key', product.key);

  if (user?.loginName) {
    pushUnique(testInfo, 'Login Name', user.loginName);
  }
  if (user?.entityName || user?.facilityName) {
    pushUnique(testInfo, 'Entity', user.entityName || user.facilityName);
  }
  if (user?.firstName || user?.lastName) {
    pushUnique(testInfo, 'Person', `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim());
  }
  if (user?.email) {
    pushUnique(testInfo, 'Email', user.email);
  }
}

function annotationSiteName(site) {
  const key = String(site?.key || '').trim().toUpperCase();
  if (siteReportNames[key]) return siteReportNames[key];

  return String(site?.displayName || '')
    .replace(/\s+User Registration\s*$/i, '')
    .trim();
}

function pushUnique(testInfo, type, description) {
  if (!description) return;
  if (testInfo.annotations.some((annotation) => (
    annotation.type === type && annotation.description === description
  ))) return;

  testInfo.annotations.push({ type, description });
}
