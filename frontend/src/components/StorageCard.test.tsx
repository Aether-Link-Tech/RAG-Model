import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import StorageCard from './StorageCard';
import type { UploadCheckResponse } from '../types';

const MB = 1024 * 1024;

function show(used: number, limit: number) {
  const quota = { storage_used: used, storage_limit: limit, uploads_left: 5 } as UploadCheckResponse;
  return render(<StorageCard quota={quota} />);
}

describe('StorageCard', () => {
  it('shows how much is used and how much is left', () => {
    show(256 * MB, 1024 * MB);
    expect(screen.getByRole('progressbar', { name: 'Storage used' })).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByText('256 MB')).toBeInTheDocument();
    expect(screen.getByText('768 MB')).toBeInTheDocument();
    expect(screen.getByText('5 uploads left')).toBeInTheDocument();
  });

  it('never shows less than nothing left', () => {
    show(1100 * MB, 1024 * MB);
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByText('0 B')).toBeInTheDocument();
  });

  it('shows only the used space when there is no limit', () => {
    show(256 * MB, 0);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText('Left')).not.toBeInTheDocument();
  });
});
