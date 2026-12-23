// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Badge, Chip, CountBadge, StatusPill } from './primitives/badge';
import { ColorPicker } from './primitives/color-picker';
import {
  LABEL_COLORS,
  LABEL_COLOR_NAMES,
  colorForString,
  isLabelColor,
  labelColorStyle,
  toLabelColor,
} from './primitives/label-color';

describe('label colors', () => {
  it('names every palette color once', () => {
    expect(Object.keys(LABEL_COLOR_NAMES).sort()).toEqual([...LABEL_COLORS].sort());
    expect(new Set(LABEL_COLORS).size).toBe(LABEL_COLORS.length);
  });

  it('validates and coerces palette names', () => {
    expect(isLabelColor('green')).toBe(true);
    expect(isLabelColor('chartreuse')).toBe(false);
    expect(toLabelColor(42)).toBe('gray');
    expect(toLabelColor('nope', 'blue')).toBe('blue');
  });

  it('exposes css variables and a steady color for a string', () => {
    expect(labelColorStyle('teal')).toMatchObject({
      '--lc-bg': 'var(--label-teal)',
      '--lc-fg': 'var(--label-teal-fg)',
    });
    expect(colorForString('Ana Duarte')).toBe(colorForString('Ana Duarte'));
    expect(isLabelColor(colorForString(''))).toBe(true);
  });
});

describe('badges', () => {
  it.each([
    ['neutral', 'neutral'],
    ['success', 'positive'],
    ['warning', 'caution'],
    ['danger', 'critical'],
    ['info', 'info'],
  ] as const)('draws tone %s as the shared %s pill', (tone, pillTone) => {
    const markup = renderToStaticMarkup(<Badge tone={tone}>Active</Badge>);
    expect(markup).toContain('class="ks-dash-pill"');
    expect(markup).toContain(`data-tone="${pillTone}"`);
  });

  it('draws outline as a tag with no marker', () => {
    const markup = renderToStaticMarkup(
      <Badge tone="outline" icon={<svg />}>
        You
      </Badge>,
    );
    expect(markup).toContain('class="ks-dash-tag"');
    expect(markup).not.toContain('<svg');
  });

  it('draws nothing for a zero count and caps large counts', () => {
    expect(renderToStaticMarkup(<CountBadge count={0} />)).toBe('');
    expect(renderToStaticMarkup(<CountBadge count={240} />)).toContain('99+');
  });

  it('keeps label pills and selected chips free of the brand color', () => {
    expect(renderToStaticMarkup(<StatusPill label="Working on it" color="orange" />)).not.toMatch(
      /bg-primary|ring-primary|border/,
    );
    const chip = renderToStaticMarkup(
      <Chip selected onClick={() => undefined}>
        Enterprise
      </Chip>,
    );
    expect(chip).toContain('ring-border-strong');
    expect(chip).not.toContain('ring-primary');
  });
});

describe('color picker', () => {
  it('offers each color by name and reports the one picked', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const change = vi.fn();
    try {
      await act(async () => {
        root.render(<ColorPicker value="green" onChange={change} colors={['green', 'teal']} />);
      });
      const options = [...host.querySelectorAll('button')];
      expect(options).toHaveLength(2);
      const teal = options.find((option) => option.getAttribute('aria-label')?.includes('Teal'))!;
      await act(async () => teal.click());
      expect(change).toHaveBeenCalledWith('teal');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});
