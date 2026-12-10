import { sites } from '../config/sites.js';
import { EntityStrategy } from '../strategies/EntityStrategy.js';
import { NvrcpStrategy } from '../strategies/NvrcpStrategy.js';

const strategies = {
  entity: { Strategy: EntityStrategy, productKinds: ['entity'] },
  nvrcp: { Strategy: NvrcpStrategy, productKinds: ['entity', 'profile'] },
};

export const registeredStrategyKinds = Object.freeze(Object.keys(strategies));

export function supportsProductKind(strategyKey, productKind) {
  return strategies[strategyKey]?.productKinds.includes(productKind) || false;
}

export const siteRegistry = {
  sites,
  createStrategy(combination, context) {
    const Strategy = strategies[combination.site.strategy]?.Strategy;
    if (!Strategy) throw new Error(`No registration strategy configured for site "${combination.site.key}".`);
    return new Strategy({ ...context, site: combination.site, product: combination.product });
  },
};
