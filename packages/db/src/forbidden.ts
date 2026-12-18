import { writeAudit, type AuditSource } from './audit';
import { runAuthMember } from './request-actor';

/**
 * Call after a denied operation has unwound (its own transaction may roll back).
 * Only use identifiers from a verified membership or resolved platform token.
 * Never attribute a pre-auth refusal to a client-supplied workspace.
 */
export async function auditForbidden(
  source: AuditSource,
  actorId: string,
  orgId: string,
  withCore: (work: (db: Parameters<typeof writeAudit>[0]) => Promise<void>) => Promise<void>,
): Promise<void> {
  try {
    await runAuthMember(actorId, orgId, () =>
      withCore((db) =>
        writeAudit(db, {
          orgId,
          actorId,
          source,
          action: 'auth.forbidden',
          entityType: 'organization',
          entityId: orgId,
        }),
      ),
    );
  } catch {
    // Preserve the original denial. Driver errors may contain SQL and bound parameters.
    console.error('[audit] unable to record auth.forbidden', { source });
  }
}
