import { describe, expect, it } from 'vitest';
import { ALERT_KINDS } from '@/lib/constants';
import {
  RULE_KINDS,
  kindsOffered,
  hideLinesInText,
  readThreshold,
  ruleHasLine,
  ruleNameWithoutMoney,
  ruleSentence,
  storedRuleName,
  tellSentence,
  thresholdText,
  tidyThreshold,
  workDaysText,
} from './rule-kinds';

describe('rule sentences', () => {
  it('has words for every kind, with no dashes', () => {
    for (const kind of ALERT_KINDS) {
      const sentence = ruleSentence(kind, RULE_KINDS[kind].threshold?.fallback || null);
      expect(sentence.startsWith('Tell me when ')).toBe(true);
      expect(sentence).not.toMatch(/[–—]|--/);
    }
  });
  it('puts the line in the sentence', () => {
    expect(ruleSentence('margin_below', '15.0000')).toBe("Tell me when a job's margin is heading under 15%.");
    expect(ruleSentence('missing_time_above', '2000.0000')).toBe(
      'Tell me when more than $2,000 of paid time this month is not on any job.',
    );
    expect(ruleSentence('unbilled_above', null)).toBe(
      'Tell me when finished work worth more than your workspace limit is not billed.',
    );
  });
});

describe('thresholds', () => {
  it('reads what a person types', () => {
    expect(readThreshold('percent', '15')).toBe('15');
    expect(readThreshold('percent', '12.5%')).toBe('12.5');
    expect(readThreshold('dollars', '$2,000')).toBe('2000');
  });
  it('refuses what cannot be a line', () => {
    expect(readThreshold('percent', '0')).toBeNull();
    expect(readThreshold('percent', '100')).toBeNull();
    expect(readThreshold('percent', 'abc')).toBeNull();
    expect(readThreshold('dollars', '-5')).toBeNull();
  });
  it('shows stored lines the short way', () => {
    expect(thresholdText('percent', '15.0000')).toBe('15%');
    expect(thresholdText('dollars', '2000.5000')).toBe('$2,000.5');
    expect(thresholdText('percent', null)).toBeNull();
    expect(tidyThreshold('15.0000')).toBe('15');
    expect(tidyThreshold(null)).toBe('');
  });
});

describe('tellSentence', () => {
  it('lists roles and people', () => {
    expect(tellSentence(['owner', 'admin'], ['Dana Ortiz'])).toBe('Tells owners, admins and Dana Ortiz.');
    expect(tellSentence(['manager'], [])).toBe('Tells managers.');
    expect(tellSentence([], [])).toContain('Nobody gets a message');
  });
});

describe('rule lines and readers without money', () => {
  it('leaves the line out of the sentence when money is hidden', () => {
    expect(ruleSentence('missing_time_above', '2000.0000', { moneyHidden: true })).toBe(
      'Tell me when more than a set amount of paid time this month is not on any job.',
    );
    expect(ruleSentence('overhead_rate_off', '1000.0000', { moneyHidden: true })).toBe(
      'Tell me when my overhead rate is off by more than a set amount over 3 months.',
    );
    expect(ruleSentence('margin_below', '15.0000', { moneyHidden: true })).toBe(
      "Tell me when a job's margin is heading under a set line.",
    );
    expect(ruleSentence('job_losing', null, { moneyHidden: true })).toBe(
      'Tell me when a job is losing money.',
    );
  });

  it('shows a count of days to every reader, because days are not money', () => {
    // Round three: a supervisor who gets this alert could not see how many days trigger it.
    for (const moneyHidden of [true, false]) {
      expect(ruleSentence('no_entry_days', null, { moneyHidden, facts: { noEntryDays: 3 } })).toBe(
        'Tell me when an active job has nothing logged for 3 work days.',
      );
      expect(ruleSentence('no_entry_days', null, { moneyHidden, facts: { noEntryDays: 1 } })).toBe(
        'Tell me when an active job has nothing logged for 1 work day.',
      );
    }
    // With no count in hand the words stay true.
    expect(ruleSentence('no_entry_days', null, { moneyHidden: true })).toBe(
      'Tell me when an active job has nothing logged for a few work days.',
    );
    expect(workDaysText(null)).toBe('a few work days');
    expect(workDaysText(0)).toBe('a few work days');
    // A money line stays hidden next to the facts.
    expect(ruleSentence('margin_below', '15', { moneyHidden: true, facts: { noEntryDays: 3 } })).not.toMatch(
      /15|%/,
    );
  });
  it('never stores a line in the name of a rule', () => {
    for (const kind of ALERT_KINDS) {
      const name = storedRuleName(kind);
      expect(name, kind).not.toMatch(/[$%]|\d{3,}/);
      expect(name.endsWith('.'), kind).toBe(false);
    }
  });

  it('takes dollars and percents out of free text', () => {
    expect(hideLinesInText('Tell me when more than $2,000 is lost')).toBe(
      'Tell me when more than a set amount is lost',
    );
    expect(hideLinesInText('under 12.5% or $1.5k')).toBe('under a set line or a set amount');
    expect(hideLinesInText('nothing logged for 3 work days')).toBe('nothing logged for 3 work days');
    expect(
      ruleNameWithoutMoney(
        'unbilled_above',
        'Tell me when finished work worth more than $5,000 is not billed',
      ),
    ).toBe('Tell me when finished work worth more than a set amount is not billed');
    expect(ruleNameWithoutMoney('made_up_kind', 'Over $90')).toBe('Over a set amount');
    expect(ruleHasLine('margin_below')).toBe(true);
    expect(ruleHasLine('job_losing')).toBe(false);
  });
});

describe('the rule kinds a workspace is offered (UX-08)', () => {
  it('offers a standalone workspace no rule that reads another app', () => {
    const kinds = kindsOffered({ wms: false, crm: false });
    expect(kinds).not.toContain('wms_shortage');
    expect(kinds).not.toContain('deal_won_no_job');
    expect(kinds).toContain('margin_below');
    expect(kinds.every((kind) => RULE_KINDS[kind].needsApp === undefined)).toBe(true);
  });

  it('offers each connected app its rule, and all of them to a full workspace', () => {
    expect(kindsOffered({ wms: true, crm: false })).toContain('wms_shortage');
    expect(kindsOffered({ wms: true, crm: false })).not.toContain('deal_won_no_job');
    expect([...kindsOffered({ wms: true, crm: true })].sort()).toEqual([...ALERT_KINDS].sort());
  });

  it('keeps the kind of the rule being edited, whatever the workspace has', () => {
    expect(kindsOffered({ wms: false, crm: false }, 'wms_shortage')).toContain('wms_shortage');
  });

  it('tells no one to buy an app', () => {
    for (const kind of ALERT_KINDS) expect(RULE_KINDS[kind].help).not.toMatch(/^Needs KitStak/);
  });
});
