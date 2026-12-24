import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Snowfall } from './snowfall';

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
  });

  it('draws a decorative canvas that screen readers skip', () => {
    mockReducedMotion(false);
    render(<Snowfall className="pointer-events-none" />);
    const canvas = screen.getByTestId('snowfall');
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas).toHaveAttribute('aria-hidden', 'true');
    expect(canvas).toHaveClass('pointer-events-none');
  });

  it('shows no snow when the user asks to reduce motion', () => {
    mockReducedMotion(true);
    render(<Snowfall />);
    expect(screen.queryByTestId('snowfall')).toBeNull();
  });
});
