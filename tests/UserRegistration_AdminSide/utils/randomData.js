// Generate fresh names and required person details for each configured product.
// The adapter shares maintained ALiS data-generation rules by source product.
import { buildEntityName } from '../../ALiS_BusinessEntity_Baseline/utils/randomData.js';
import { resolveBusinessUnit as resolveBusinessEntityUnit } from '../../ALiS_BusinessEntity_Baseline/config/BusinessUnit.js';
import { resolveBusinessUnit as resolveIndividualUnit } from '../../ALiS_IndividualProfile_Baseline/config/BusinessUnit.js';

// CRN is used by the AdminSide registration suite but has no baseline workbook
// in the Business Entity comparison framework. Keep this adapter local so the
// baseline product registry and its workbook validation remain unchanged.
const adminSideBusinessEntitySources = {
  CRN: {
    id: 'CRN',
    name: 'Cranes',
    urlKey: 'LNI',
    createBusinessUnitValue: 'CRN',
    createEntityNameFieldNames: ['Entity Name'],
  },
};

export async function generateEntityName(prefix) {
  const name = await buildEntityName(prefix);
  if (!String(name || '').trim()) throw new Error(`Could not generate a name for prefix "${prefix}".`);
  return name;
}

export function resolveBusinessEntityRunData(sourceBusinessUnit) {
  const key = String(sourceBusinessUnit || '').trim().toUpperCase();
  const adminSideSource = adminSideBusinessEntitySources[key];
  if (adminSideSource) {
    return {
      ...adminSideSource,
      createEntityNameFieldNames: [...adminSideSource.createEntityNameFieldNames],
    };
  }

  return resolveBusinessEntityUnit(sourceBusinessUnit);
}

export function resolveIndividualProfileRunData(sourceBusinessUnit) {
  return resolveIndividualUnit(sourceBusinessUnit);
}
