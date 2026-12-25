import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Snowfall, ballRadius, canStartSnowball } from './snowfall';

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
