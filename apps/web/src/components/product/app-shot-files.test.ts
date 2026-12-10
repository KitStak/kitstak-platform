import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { CRM_SHOTS } from '../crm/crm-shots';
import { FLOW_SHOTS } from '../flow/flow-shots';
import { PROJECTS_SHOTS } from '../projects/projects-shots';
import { WMS_SHOTS } from '../wms/wms-shots';
import type { AppShotSlot } from './app-shot';

const PAGES: Readonly<Record<string, Readonly<Record<string, AppShotSlot>>>> = {
  wms: WMS_SHOTS,
  crm: CRM_SHOTS,
  projects: PROJECTS_SHOTS,
  home: FLOW_SHOTS,
};

describe.each(Object.entries(PAGES))('%s page screenshots', (_app, slots) => {
  test.each(Object.entries(slots))('%s is a real screenshot on disk with its size and alt', (_key, slot) => {
    expect(slot.file).toBeTruthy();
    const onDisk = path.join(process.cwd(), 'public', slot.file!);
    expect(existsSync(onDisk)).toBe(true);
    expect(statSync(onDisk).size).toBeLessThan(200 * 1024);
    expect(slot.alt).toBeTruthy();
    expect(slot.width && slot.height).toBeTruthy();
  });
});
