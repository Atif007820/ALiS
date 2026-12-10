import { buildCraneRunData } from '../data/CraneRunData.js';

const entityProduct = (key, name, sourceBusinessUnit = key, entityPrefix = key, runDataFactory, aliases = []) => ({
  key,
  name,
  kind: 'entity',
  sourceBusinessUnit,
  entityPrefix,
  ...(runDataFactory ? { runDataFactory } : {}),
  ...(aliases.length ? { aliases } : {}),
});

const profileProduct = (key, name, sourceBusinessUnit = key) => ({
  key,
  name,
  kind: 'profile',
  sourceBusinessUnit,
});

export const sites = {
  DPBH: {
    key: 'DPBH',
    name: 'DPBH',
    strategy: 'entity',
    urlKey: 'DPBH',
    products: [
      entityProduct('CCP', 'Child Care Program'),
      entityProduct('EHS', 'Environmental Health Section'),
      entityProduct('HF', 'Health Facility'),
      entityProduct('KPS', 'Kitchen Pool & Spa'),
      entityProduct('ML', 'Medical Laboratory'),
    ],
  },
  NJ: {
    key: 'NJ',
    name: 'New Jersey',
    strategy: 'entity',
    urlKey: 'NJ',
    products: [
      entityProduct('BB', 'Blood Bank'),
      entityProduct('CLAB', 'Clinical Laboratory'),
      entityProduct('ESF', 'Embryo Storage Facility'),
      entityProduct('HMB', 'Human Milk Bank'),
    ],
  },
  LNI: {
    key: 'LNI',
    name: 'LNI',
    strategy: 'entity',
    urlKey: 'LNI',
    products: [
      entityProduct('CL', 'Child Labor'),
      entityProduct('HLS', 'Health Labour Standards'),
      entityProduct('CONV_BO', 'Conveyance Building Owner'),
      entityProduct('CONV_CC', 'Conveyance Contractor'),
      entityProduct('CONV_PM', 'Conveyance Property Manager'),
      entityProduct(
        'CRN_CertifiedEmployer',
        'Crane Certified Employer',
        'CRN',
        'CRN_CE',
        () => buildCraneRunData('certifiedEmployer'),
        ['CRN_CE'],
      ),
      entityProduct(
        'CRN_PrimeContractor',
        'Crane Prime Contractor',
        'CRN',
        'CRN_PC',
        () => buildCraneRunData('primeContractor'),
        ['CRN_PC'],
      ),
      entityProduct(
        'CRN_CraneOwner',
        'Crane Owner',
        'CRN',
        'CRN_CO',
        () => buildCraneRunData('craneOwner'),
        ['CRN_CO'],
      ),
    ],
  },
  NVRCP: {
    key: 'NVRCP',
    name: 'NVRCP',
    strategy: 'nvrcp',
    urlKey: 'NVRCP',
    products: [
      entityProduct('MQSA', 'MQSA', 'MAMMO', 'MQSA'),
      entityProduct('RM', 'Radioactive Materials'),
      entityProduct('RPM', 'Radiation Producing Machines'),
      profileProduct('MAMMO', 'Mammographer'),
    ],
  },
};

export function availableSiteKeys() {
  return Object.keys(sites);
}
