import { describe, expect, it } from 'vitest';
import { metadataTouchesKitstak, parseMetadataJson, redactOrgMetadata } from './org-metadata';

describe('org metadata helpers', () => {
  it('reads the metadata string as an object', () => {
    expect(parseMetadataJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseMetadataJson(null)).toEqual({});
    expect(parseMetadataJson('not json')).toEqual({});
    expect(parseMetadataJson('[1,2]')).toEqual({});
  });

  it('removes only the kitstak key, from strings and objects, at any depth', () => {
    const payload = {
      id: 'org_1',
      metadata: JSON.stringify({ brand: 'blue', kitstak: { settings: { ipAllowList: ['192.0.2.1'] } } }),
      members: [{ metadata: { kitstak: { profiles: {} }, theme: 'dark' } }],
      createdAt: new Date(0),
    };
    const out = redactOrgMetadata(payload);
    expect(JSON.parse(out.metadata)).toEqual({ brand: 'blue' });
    expect(out.members[0]?.metadata).toEqual({ theme: 'dark' });
    expect(out.createdAt).toBeInstanceOf(Date);
    expect(payload.metadata).toContain('ipAllowList');
  });

  it('leaves metadata without a kitstak key as it was', () => {
    expect(redactOrgMetadata({ metadata: '{"brand":"blue"}' })).toEqual({ metadata: '{"brand":"blue"}' });
    expect(redactOrgMetadata({ metadata: null })).toEqual({ metadata: null });
  });

  it('spots a write that touches the kitstak key', () => {
    expect(metadataTouchesKitstak({ kitstak: {} })).toBe(true);
    expect(metadataTouchesKitstak('{"kitstak":1}')).toBe(true);
    expect(metadataTouchesKitstak({ brand: 'x' })).toBe(false);
    expect(metadataTouchesKitstak('bad')).toBe(false);
    expect(metadataTouchesKitstak(undefined)).toBe(false);
  });
});
