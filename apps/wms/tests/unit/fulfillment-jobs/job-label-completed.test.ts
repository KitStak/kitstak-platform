/**
 * F-34: web batches are force-completed under Job > Tasks, and the job then showed Create label greyed
 * out, so Ship order failed with "no active shipping label". A completed job still takes labels; only a
 * selection of cancelled jobs has nothing to label.
 */
import { describe, expect, it } from 'vitest';
import { createLabelClosedReason } from '@/components/jobs/job-actions';

const job = (status: string) => ({ status });

describe('Create label on closed jobs (F-34)', () => {
  it('stays available on a completed job', () => {
    expect(createLabelClosedReason([job('Completed')])).toBeNull();
    expect(createLabelClosedReason([job('Completed'), job('Cancelled')])).toBeNull();
    expect(createLabelClosedReason([job('Started'), job('Completed')])).toBeNull();
  });

  it('is off when every selected job is cancelled', () => {
    expect(createLabelClosedReason([job('Cancelled')])).toBe(
      "The selected job is cancelled; labels can't be created",
    );
    expect(createLabelClosedReason([job('Cancelled'), job('Cancelled')])).toBe(
      "The selected jobs are cancelled; labels can't be created",
    );
  });

  it('says nothing for an empty selection (the select-a-job reason covers it)', () => {
    expect(createLabelClosedReason([])).toBeNull();
  });
});
