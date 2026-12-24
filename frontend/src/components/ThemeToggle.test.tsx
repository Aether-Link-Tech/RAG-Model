import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import ThemeToggle from './ThemeToggle';
import { themeStore } from '../services/theme';

describe('ThemeToggle', () => {
  afterEach(() => {
    themeStore.setPreference('light');
  });

  it('switches between light and dark with one click each', () => {
    themeStore.setPreference('light');
    render(<ThemeToggle />);
    const toggle = screen.getByRole('switch', { name: /switch to dark mode/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(screen.getByRole('switch', { name: /switch to light mode/i })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('switch'));
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});
