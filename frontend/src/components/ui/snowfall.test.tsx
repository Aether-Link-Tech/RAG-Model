import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Snowfall, ballRadius, ballSurface, canStartSnowball, softnessAt } from './snowfall';

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: reduce && query.includes('reduce'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

describe('Snowfall', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('draws a decorative canvas that screen readers skip', () => {
    mockReducedMotion(false);
    render(<Snowfall className="pointer-events-none" />);
    const canvas = screen.getByTestId('snowfall');
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas).toHaveAttribute('aria-hidden', 'true');
    expect(canvas).toHaveClass('pointer-events-none');
  });

  it('keeps the falling flakes on their own canvas behind the page', () => {
    mockReducedMotion(false);
    render(<Snowfall className="z-30" backClassName="z-0" />);
    const back = screen.getByTestId('snowfall-back');
    expect(back).toHaveClass('z-0');
    expect(back).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('snowfall')).not.toHaveClass('z-0');
  });

  it('shows no snow when the user asks to reduce motion', () => {
    mockReducedMotion(true);
    render(<Snowfall />);
    expect(screen.queryByTestId('snowfall')).toBeNull();
  });
});

describe('canStartSnowball', () => {
  function page() {
    document.body.innerHTML = `
      <main id="area">
        <div id="empty"></div>
        <p id="text">Some answer text</p>
        <button id="btn"><span id="inner"></span></button>
        <div class="ws-composer"><div id="composer-part"></div></div>
      </main>
      <div id="outside"></div>`;
    return document.getElementById('area');
  }

  it('starts a snowball on an empty part of the page', () => {
    const area = page();
    expect(canStartSnowball(document.getElementById('empty'), area)).toBe(true);
  });

  it('keeps text, buttons and the chat input working as normal', () => {
    const area = page();
    expect(canStartSnowball(document.getElementById('text'), area)).toBe(false);
    expect(canStartSnowball(document.getElementById('inner'), area)).toBe(false);
    expect(canStartSnowball(document.getElementById('composer-part'), area)).toBe(false);
  });

  it('ignores presses outside the workspace area', () => {
    const area = page();
    expect(canStartSnowball(document.getElementById('outside'), area)).toBe(false);
    expect(canStartSnowball(null, area)).toBe(false);
  });
});

describe('ballRadius', () => {
  it('grows with the snow collected and stops at a safe size', () => {
    expect(ballRadius(0)).toBe(0);
    expect(ballRadius(Math.PI * 100)).toBeCloseTo(10);
    expect(ballRadius(1e9)).toBe(30);
  });
});

describe('ballSurface', () => {
  it('makes a rough ball that is still close to round, and different every time', () => {
    const { shape } = ballSurface();
    expect(Math.min(...shape)).toBeGreaterThan(0.7);
    expect(Math.max(...shape)).toBeLessThan(1.3);
    expect(Math.max(...shape) - Math.min(...shape)).toBeGreaterThan(0.03);
    expect(ballSurface().shape).not.toEqual(shape);
  });
});

describe('softnessAt', () => {
  const zones = [{ left: 100, top: 100, right: 300, bottom: 200 }];

  it('is soft over text, normal in the open and in between near the edge', () => {
    expect(softnessAt(zones, 200, 150)).toBe(1);
    expect(softnessAt(zones, 600, 150)).toBe(0);
    expect(softnessAt(zones, 335, 150)).toBeCloseTo(0.5);
    expect(softnessAt([], 200, 150)).toBe(0);
  });
});
