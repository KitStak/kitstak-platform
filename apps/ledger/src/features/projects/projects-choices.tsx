'use client';
/**
 * The projects and people for "Make a task in Projects", handed down once per page (Collections, a
 * customer). Null when KitStak Projects is not set up for this workspace: the buttons stay hidden.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { ProjectsChoices } from './projects-task-dialog';

const Choices = createContext<ProjectsChoices | null>(null);

export function ProjectsChoicesProvider({
  value,
  children,
}: {
  readonly value: ProjectsChoices | null;
  readonly children: ReactNode;
}) {
  return <Choices.Provider value={value}>{children}</Choices.Provider>;
}

export function useProjectsChoices(): ProjectsChoices | null {
  return useContext(Choices);
}
