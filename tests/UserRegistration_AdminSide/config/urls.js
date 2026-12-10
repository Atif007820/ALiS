import runSettings from './runSettings.json' with { type: 'json' };

export const urlProfiles = {
  DPBH: {
    key: 'DPBH',
    name: 'DPBH',
    loginUrl: 'http://172.16.3.2/ALiSDPBH2TESTING11.4.42.02/Login.aspx',
  },
  NJ: {
    key: 'NJ',
    name: 'New Jersey',
    loginUrl: 'http://172.16.3.2/ALiSNJDOH2TESTING11.4.42.02/LoginNJ.aspx',
  },
  LNI: {
    key: 'LNI',
    name: 'LNI',
    loginUrl: 'http://172.16.3.2/ALiSWADLNI2TESTING11.4.42.05/LoginCMS.aspx',
  },
  NVRCP: {
    key: 'NVRCP',
    name: 'NVRCP',
    loginUrl: 'http://172.16.3.2/ALiSNVRCP2TESTING11.4.42.02/LoginRadiation.aspx',
  },
};

export function resolveSiteUrl(siteKey, { settings = runSettings } = {}) {
  const normalizedKey = normalizeSiteKey(siteKey);
  const profile = urlProfiles[normalizedKey];
  if (!profile) {
    throw new Error(`Unknown site URL key "${normalizedKey}". Available: ${Object.keys(urlProfiles).join(', ')}.`);
  }

  const override = validateGlobalVersionOverride(settings.globalVersionOverride);
  return resolveVersionedUrl(profile.loginUrl, override, `config/urls.js > ${normalizedKey}`);
}

export function resolveVersionedUrl(loginUrl, override, location = 'Login URL') {
  let url;
  try {
    url = new URL(loginUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    throw new Error(`${location} must be an HTTP(S) URL without embedded credentials.`);
  }

  const segments = url.pathname.split('/');
  const versionedSegments = segments.flatMap((segment, index) => {
    const match = /^(ALiS.*?)(\d+\.\d+\.\d+(?:\.\d+)*)$/i.exec(segment);
    return match ? [{ index, prefix: match[1], version: match[2] }] : [];
  });
  if (versionedSegments.length !== 1) {
    throw new Error(`${location} must contain exactly one versioned ALiS application folder.`);
  }

  const original = versionedSegments[0];
  const activeOverride = validateGlobalVersionOverride(override);
  if (!activeOverride.enabled) {
    return {
      loginUrl: url.href,
      configuredLoginUrl: loginUrl,
      urlVersion: original.version,
      versionSource: 'CONFIGURED URL',
    };
  }

  segments[original.index] = `${original.prefix}${activeOverride.version}`;
  url.pathname = segments.join('/');
  return {
    loginUrl: url.href,
    configuredLoginUrl: loginUrl,
    urlVersion: activeOverride.version,
    versionSource: 'GLOBAL OVERRIDE',
  };
}

export function validateGlobalVersionOverride(value) {
  if (value === undefined) return { enabled: false };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('config/runSettings.json > globalVersionOverride must be an object with enabled and version.');
  }
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') {
    throw new Error('config/runSettings.json > globalVersionOverride.enabled must be true or false.');
  }
  if (!value.enabled) return { enabled: false };

  const version = typeof value.version === 'string' ? value.version.trim() : '';
  if (!/^\d+\.\d+\.\d+(?:\.\d+)*$/.test(version)
      || !version.split('.').every((part) => Number.isSafeInteger(Number(part)))) {
    throw new Error('config/runSettings.json > globalVersionOverride.version must be a dotted numeric version.');
  }
  return { enabled: true, version };
}

export function normalizeSiteKey(value) {
  return String(value || '').trim().toUpperCase();
}
