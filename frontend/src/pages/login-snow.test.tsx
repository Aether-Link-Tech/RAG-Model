import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { LoginForm05 } from '../components/al-edrisy/login-05';
import { readSnowSetting, saveSnowSetting } from '../utils/snowSetting';

beforeEach(() => saveSnowSetting(true));

describe('login page', () => {
  it('turns the snow off and remembers it', async () => {
    render(<MemoryRouter><LoginForm05 /></MemoryRouter>);
    expect(screen.getByTestId('snowfall')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Turn snow off' }));
    expect(screen.queryByTestId('snowfall')).not.toBeInTheDocument();
    expect(readSnowSetting()).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: 'Turn snow on' }));
    expect(screen.getByTestId('snowfall')).toBeInTheDocument();
    expect(readSnowSetting()).toBe(true);
  });
});
