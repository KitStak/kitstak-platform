import { apiRoute } from '@/server/http/api';
import { suggestNewCustomerCode } from '@/server/domain/customer-code-suggestion';

/** `GET /api/v1/customers/code-suggestion?name=` (fix list F-29): a free code for a new customer, made from the name. */
export const GET = apiRoute(
  async ({ ctx, searchParams }) => suggestNewCustomerCode(ctx, searchParams.get('name') ?? ''),
  { permission: ['invoice:write'] },
);
