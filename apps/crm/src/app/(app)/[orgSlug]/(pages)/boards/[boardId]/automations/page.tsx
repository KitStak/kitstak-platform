import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { z } from 'zod';
import { AutomationsCenter } from '@/features/automations/automations-center';
import { ParkedUpdates } from '@/features/automations/parked-updates';

export const metadata: Metadata = { title: 'Automations' };

interface BoardAutomationsPageProps {
  readonly params: Promise<{ orgSlug: string; boardId: string }>;
}

const boardIdSchema = z.uuid();

export default async function BoardAutomationsPage({ params }: BoardAutomationsPageProps) {
  const { orgSlug, boardId } = await params;
  if (!boardIdSchema.safeParse(boardId).success) notFound();
  return (
    <Suspense>
      <AutomationsCenter
        boardId={boardId}
        parked={
          <Suspense>
            <ParkedUpdates orgSlug={orgSlug} />
          </Suspense>
        }
      />
    </Suspense>
  );
}
