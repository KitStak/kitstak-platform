/** GET /api/v1/time/person?person&week (SPEC 8.8): one person's week of punches and hours. */
import { readTimeCard } from '@/server/domain/time-card-view';
import { apiRoute } from '@/server/http/api';
import { DomainError } from '@/server/errors';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(
  async ({ ctx, searchParams }) => {
    const person = searchParams.get('person');
    if (!person) throw new DomainError('VALIDATION', 'Say which person: ?person=<id>.');
    return readTimeCard(ctx, person, searchParams.get('week'));
  },
  { permission: ['crew:read', 'self:read'] },
);
