import type { CompanyInfoValues } from '@/lib/grid-defs/admin/company';

/** With one name field on screen, documents print that name. */
export function companyNames(values: CompanyInfoValues, hasLegalName: boolean): CompanyInfoValues {
  return hasLegalName ? values : { ...values, fullName: values.displayName };
}
