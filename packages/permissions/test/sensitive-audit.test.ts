/**
 * Every use of a sensitive permission leaves a record (AZ-22, PERMISSION_REGISTRY.md section 5.7). Two checks over
 * the server source of every app:
 *
 *  - Code that asks for an H permission and changes data also writes an activity, change log or audit record. "Asks
 *    for" is a `permission` option of a route or an action, or a call to a `require...` or `assert...` function with
 *    the name. Code that only reads is left alone.
 *  - Every H permission that lets a person change something is seen by the first check, or is listed under
 *    `elsewhere` in `sensitive-audit.json`: with the function that writes its record (`file#name`), with the table
 *    whose database trigger writes it (`trigger:table`), or with the reason that there is nothing to record
 *    (`none: reason`).
 *
 * It proves that the record is written on some way through the action, not on every way. A function that writes its
 * record another way is listed under `exceptions` with the reason, and an entry that is no longer needed fails.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS, isSensitive } from '../src';
import { isRead } from '../src/registry';
import listed from './sensitive-audit.json';
import { ROOT, find, sourcesIn, stringsIn, unitsOf, wayTo, type Unit } from './source-graph';

const APPS = ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
const exceptions: Readonly<Record<string, string>> = listed.exceptions;
const elsewhere: Readonly<Record<string, string>> = listed.elsewhere;

/** The frame around every request. It writes a record when it refuses, which says nothing about the action. */
const FRAME =
  /\/define-route\.ts$|\/actions\/_\w+\.ts$|\/server\/(session\.ts$|rbac\/|auth\/)|^packages\/(auth|permissions|ui|entitlements|config)\//;
const TABLE = 'activity|activityLog|auditLog|changeLog|billingAuditLog';
const SQL_TABLE = 'activity|activity_log|audit_log|change_log|billing_audit_log|role_change_log';
const RECORD = new RegExp(
  String.raw`\.insert\(\s*(?:\w+\.)?(?:${TABLE})\s*,?\s*\)|\binsert into (?:\w+\.)?(?:${SQL_TABLE})\b`,
  'i',
);
/** A record a route writes itself: `audit(...)` of `defineRoute`, or the `audit` option of `withApi`. */
const ROUTE_RECORD = /\baudit\(|\baudit:/;
const WRITE =
  /\b(?:tx|db|executor|sp|conn|client)\s*\.(?:insert|update|delete)\(|\binsert into\b|\bupdate [\w."$ {}]+\sset\b|\bdelete from\b/i;

const id = (unit: Unit): string => unit.file + '#' + unit.name;
const writesRecord = (unit: Unit): boolean =>
  RECORD.test(unit.text) || (unit.file.endsWith('/route.ts') && ROUTE_RECORD.test(unit.text));
const enter = (unit: Unit): boolean =>
  !FRAME.test(unit.file) || unit.name === 'writeAudit' || unit.name === 'recordAudit';
const setup = new Set(Object.keys(listed.setup));
const recorded = (unit: Unit): boolean => wayTo(unit, writesRecord, enter) !== null;
const changesData = (unit: Unit): boolean =>
  wayTo(
    unit,
    (u) => WRITE.test(u.text),
    (u) => enter(u) && !setup.has(id(u)),
  ) !== null;

/** The names a unit asks for. */
function asked(unit: Unit): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    const from =
      ts.isPropertyAssignment(node) && /^permissions?$/.test(node.name.getText())
        ? [node.initializer]
        : ts.isCallExpression(node) && /^(?:\w+\.)*(?:require|assert)\w*$/.test(node.expression.getText())
          ? node.arguments
          : [];
    for (const expression of from) for (const name of stringsIn(unit.file, expression)) names.add(name);
    ts.forEachChild(node, visit);
  };
  visit(unit.node);
  return names;
}

/** The sensitive permissions that let a person change something, by the name each app uses for them. */
function changing(app: string): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const { id: permission, today } of PERMISSIONS) {
    if (!isSensitive(permission) || isRead(permission)) continue;
    names.set(permission, permission);
    for (const name of today)
      if (name.startsWith(app + ' ')) names.set(name.slice(app.length + 1), permission);
  }
  return names;
}

interface Found {
  readonly seen: ReadonlySet<string>;
  readonly checked: number;
  readonly silent: readonly string[];
}

let found: Found | undefined;
function scan(): Found {
  if (found) return found;
  const seen = new Set<string>();
  const silent: string[] = [];
  let checked = 0;
  for (const app of APPS) {
    const names = changing(app);
    for (const file of sourcesIn('apps/' + app + '/src')) {
      if (!/\/src\/(?:server|app\/api)\/|\/server\/|\/actions(?:\/|\.ts$)/.test(file) || FRAME.test(file))
        continue;
      for (const unit of unitsOf(file)) {
        const permissions = [...asked(unit)].flatMap((name) => names.get(name) ?? []);
        if (permissions.length === 0) continue;
        if (recorded(unit)) for (const permission of permissions) seen.add(permission);
        else if (changesData(unit)) silent.push(id(unit));
        else continue;
        checked++;
      }
    }
  }
  return (found = { seen, checked, silent: silent.sort() });
}

const unitAt = (entry: string): Unit | null => {
  const [file, name] = entry.split('#');
  return find(file!, name!);
};

describe('a sensitive action leaves a record (AZ-22)', () => {
  it('sees the real actions, or an empty scan would report nothing', () => {
    expect(scan().checked).toBeGreaterThan(300);
    expect(scan().seen.has('ledger.journal.post')).toBe(true);
    expect(scan().seen.has('wms.shipment_orders.void_label')).toBe(true);
  });

  it('writes a record wherever code asks for a sensitive permission and changes data', () => {
    expect(
      scan().silent,
      'write an activity record next to the change, or list the function in sensitive-audit.json with the reason',
    ).toEqual(Object.keys(exceptions).sort());
  });

  it('covers every sensitive permission that lets a person change something', () => {
    const rest = PERMISSIONS.filter(
      ({ id: permission }) => isSensitive(permission) && !isRead(permission) && !scan().seen.has(permission),
    ).map(({ id: permission }) => permission);
    expect(rest.sort()).toEqual(Object.keys(elsewhere).sort());
    const migrations = join(ROOT, 'packages/db/drizzle');
    const sql = readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => readFileSync(join(migrations, name), 'utf8'))
      .join('\n');
    for (const [permission, entry] of Object.entries(elsewhere)) {
      if (/^none: \S/.test(entry)) continue;
      const table = /^trigger:(core\.\w+)$/.exec(entry)?.[1];
      if (table) {
        const trigger = new RegExp(String.raw`CREATE TRIGGER audit_\w+ AFTER [^;]*\bON ${table}\b`);
        expect(sql, permission + ': ' + entry).toMatch(trigger);
        continue;
      }
      const unit = unitAt(entry);
      expect(unit, permission + ': ' + entry + ' is gone').not.toBeNull();
      expect(recorded(unit!), permission + ': ' + entry).toBe(true);
    }
  });

  it('names setup helpers that exist', () => {
    for (const entry of Object.keys(listed.setup)) expect(unitAt(entry), entry).not.toBeNull();
  });
});
