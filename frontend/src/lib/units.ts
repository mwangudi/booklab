import { useMemo } from 'react';
import { PRODUCT_UNITS } from './categories';
import { useApi } from './useApi';

export interface Unit {
  id: number;
  name: string;
}

/**
 * The units of measure offered in pickers (Catalogue & Stock → Units of measure).
 * Until the list loads, or on a laptop that has not received it yet, the built-in
 * ones stand in. `options(current)` always includes the unit already on the record,
 * so one since renamed or taken off the list still shows.
 */
export function useUnits() {
  const { data, refresh } = useApi<Unit[]>('/api/units');
  return useMemo(() => {
    const names: readonly string[] = data?.length ? data.map((u) => u.name) : PRODUCT_UNITS;
    const options = (current?: string) =>
      (current && !names.includes(current) ? [...names, current] : names).map((u) => ({ value: u, label: u }));
    return { options, refresh };
  }, [data, refresh]);
}
