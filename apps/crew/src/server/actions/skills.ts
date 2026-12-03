'use server';
/** Certifications and skills (docs/crew/SPEC.md 6.1 `/skills`, `/people/[id]` Skills tab, `/schedule/templates`). */
import type { z } from 'zod';
import {
  addRequirementOperation,
  archiveCertTypeOperation,
  archiveSkillOperation,
  removeCardOperation,
  removeCertificationOperation,
  removeRequirementOperation,
  saveCertificationOperation,
  saveCertTypeOperation,
  saveSkillOperation,
  setSkillLevelOperation,
  setSkillLevelsOperation,
  snoozeEndingOperation,
} from '@/server/operations/skills';
import { runAction } from './_action';

export async function saveCertTypeAction(input: z.input<typeof saveCertTypeOperation.schema>) {
  return runAction(saveCertTypeOperation.schema, input, saveCertTypeOperation.run);
}
export async function archiveCertTypeAction(input: z.input<typeof archiveCertTypeOperation.schema>) {
  return runAction(archiveCertTypeOperation.schema, input, archiveCertTypeOperation.run);
}
export async function saveSkillAction(input: z.input<typeof saveSkillOperation.schema>) {
  return runAction(saveSkillOperation.schema, input, saveSkillOperation.run);
}
export async function archiveSkillAction(input: z.input<typeof archiveSkillOperation.schema>) {
  return runAction(archiveSkillOperation.schema, input, archiveSkillOperation.run);
}
export async function saveCertificationAction(input: z.input<typeof saveCertificationOperation.schema>) {
  return runAction(saveCertificationOperation.schema, input, saveCertificationOperation.run);
}
export async function removeCertificationAction(input: z.input<typeof removeCertificationOperation.schema>) {
  return runAction(removeCertificationOperation.schema, input, removeCertificationOperation.run);
}
export async function removeCardAction(input: z.input<typeof removeCardOperation.schema>) {
  return runAction(removeCardOperation.schema, input, removeCardOperation.run);
}
export async function setSkillLevelAction(input: z.input<typeof setSkillLevelOperation.schema>) {
  return runAction(setSkillLevelOperation.schema, input, setSkillLevelOperation.run);
}
export async function setSkillLevelsAction(input: z.input<typeof setSkillLevelsOperation.schema>) {
  return runAction(setSkillLevelsOperation.schema, input, setSkillLevelsOperation.run);
}
export async function addRequirementAction(input: z.input<typeof addRequirementOperation.schema>) {
  return runAction(addRequirementOperation.schema, input, addRequirementOperation.run);
}
export async function removeRequirementAction(input: z.input<typeof removeRequirementOperation.schema>) {
  return runAction(removeRequirementOperation.schema, input, removeRequirementOperation.run);
}
/** A per reader reminder, not business data: works in view only too. */
export async function snoozeEndingAction(input: z.input<typeof snoozeEndingOperation.schema>) {
  return runAction(snoozeEndingOperation.schema, input, snoozeEndingOperation.run, { read: true });
}
