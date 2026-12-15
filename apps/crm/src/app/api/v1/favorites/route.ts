import { withApi } from '@/server/api';
import {
  addFavorite,
  entityRefSchema,
  listFavorites,
  removeFavorite,
  reorderFavorite,
  reorderFavoriteSchema,
} from '@/server/services/personal';
import { svc } from '../_lib/route-helpers';

export const GET = withApi({ personalWorkspace: true, permission: 'org:read' }, (ctx) =>
  listFavorites(svc(ctx)),
);

export const POST = withApi(
  { personalWorkspace: true, permission: 'org:read', body: entityRefSchema },
  (ctx) => addFavorite(svc(ctx), ctx.body),
);

export const PATCH = withApi(
  { personalWorkspace: true, permission: 'org:read', body: reorderFavoriteSchema },
  (ctx) => reorderFavorite(svc(ctx), ctx.body),
);

export const DELETE = withApi(
  { personalWorkspace: true, permission: 'org:read', body: entityRefSchema },
  (ctx) => removeFavorite(svc(ctx), ctx.body),
);
