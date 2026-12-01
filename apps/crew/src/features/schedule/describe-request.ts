/** Plain words for a shift request, shared by the requests page and My work. Pure module. */
import type { RequestDto } from '@/server/domain/shift-requests';
import { shortDay } from '@/lib/notices';

/** One line that says what the request is, in plain words. */
export function describeRequest(request: RequestDto): string {
  const when = `${shortDay(request.shift.workDate)}, ${request.shift.time}`;
  if (request.kind === 'pickup') return `${request.toName ?? 'Someone'} asks to pick up ${when}.`;
  if (request.kind === 'drop') return `${request.fromName ?? 'Someone'} asks to drop ${when}.`;
  const other = request.toShift ? `${shortDay(request.toShift.workDate)}, ${request.toShift.time}` : 'another shift';
  return `${request.fromName ?? 'Someone'} asks to swap ${when} with ${request.toName ?? 'a coworker'} on ${other}.`;
}
