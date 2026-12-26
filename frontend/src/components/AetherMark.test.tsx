import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import AetherMark from './AetherMark';

describe('AetherMark', () => {
  it('shows the logo with a name for screen readers when given a title', () => {
    render(<AetherMark title="Aether Link logo" />);
    expect(screen.getByRole('img', { name: 'Aether Link logo' })).toBeInTheDocument();
  });

  it('adds the snow cap and flakes only while snowing', () => {
    const { container, rerender } = render(<AetherMark />);
    expect(container.querySelector('.aether-mark__cap')).toBeNull();
    rerender(<AetherMark snowing />);
    expect(container.querySelector('.aether-mark__cap')).not.toBeNull();
    expect(container.querySelectorAll('.aether-mark__flake').length).toBeGreaterThan(0);
  });
});
