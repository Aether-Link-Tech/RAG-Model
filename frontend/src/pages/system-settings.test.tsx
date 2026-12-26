import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import type { SearchSettings, User } from '../types';

vi.mock('../services/adminService', () => ({
  getSearchSettings: vi.fn(),
  updateSearchSettings: vi.fn(),
  resetSearchSettings: vi.fn(),
  getChromaStatus: vi.fn(),
  reconnectChroma: vi.fn(),
  getChromaDocuments: vi.fn(),
  getChromaDocumentDetail: vi.fn(),
  bulkDeleteChromaDocuments: vi.fn(),
  bulkDownloadChromaDocuments: vi.fn(),
  getChromaIntegrity: vi.fn(),
  fetchUserHealth: vi.fn(),
  fetchAuditLog: vi.fn(),
}));
vi.mock('../services/documentService', () => ({
  listDocuments: vi.fn(async () => []),
  uploadCheck: vi.fn(async () => null),
}));
vi.mock('../services/searchService', () => ({
  liveSearch: vi.fn(),
  queryRetrieval: vi.fn(),
}));

import * as admin from '../services/adminService';

const adminUser: User = {
  id: 'admin-1',
  email: 'admin@example.com',
  role: 'admin',
  created_at: '2026-01-01T00:00:00Z',
  is_deleted: false,
};

const INITIAL_SETTINGS: SearchSettings = {
  search_mode: 'hybrid',
  min_similarity: 0.5,
  min_keyword_relevance: 0.15,
  default_top_k: 5,
  max_top_k: 20,
  embedding_model: 'nomic-embed-text',
  embedding_model_version: '1.5',
  distance_metric: 'cosine',
  updated_at: null,
  updated_by: null,
  is_default: true,
};

function renderPage() {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/admin/settings']}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  session.start('tok', adminUser, 3600);
  vi.mocked(admin.getSearchSettings).mockResolvedValue(INITIAL_SETTINGS);
});

describe('SystemSettingsPage (/admin/settings)', () => {
  it('loads and displays active strategy, sliders, and vector engine metadata', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'System Settings' })).toBeInTheDocument();

    const hybridRadio = screen.getByRole('radio', { name: /Hybrid \(Cosine Similarity \+ Keyword RRF\)/i });
    expect(hybridRadio).toBeChecked();

    const minSimSlider = screen.getByLabelText(/Min Cosine Similarity/i) as HTMLInputElement;
    expect(minSimSlider.value).toBe('0.5');
    expect(screen.getByText('50% / 0.50')).toBeInTheDocument();

    const minKeywordSlider = screen.getByLabelText(/Min Keyword Relevance/i) as HTMLInputElement;
    expect(minKeywordSlider.value).toBe('0.15');
    expect(screen.getByText('15% / 0.15')).toBeInTheDocument();

    const topKInput = screen.getByLabelText(/Default Top-K Results/i) as HTMLInputElement;
    expect(topKInput.value).toBe('5');

    // Active Vector Engine read-only metadata
    expect(screen.getByText('nomic-embed-text')).toBeInTheDocument();
    expect(screen.getByText('1.5')).toBeInTheDocument();
    expect(screen.getByText('cosine')).toBeInTheDocument();
    expect(screen.getByText('Using environment defaults')).toBeInTheDocument();

    // Save button should start disabled when clean
    expect(screen.getByRole('button', { name: /Save changes/i })).toBeDisabled();
  });

  it('updates search strategy to Semantic and saves adjusted min similarity with toast', async () => {
    const user = userEvent.setup();
    const updatedSettings: SearchSettings = {
      ...INITIAL_SETTINGS,
      search_mode: 'semantic',
      min_similarity: 0.65,
      updated_at: '2026-12-25T21:10:00Z',
      updated_by: 'admin@example.com',
      is_default: false,
    };
    vi.mocked(admin.updateSearchSettings).mockResolvedValue(updatedSettings);

    renderPage();

    const semanticRadio = await screen.findByRole('radio', { name: /Semantic \(Cosine Similarity\)/i });
    await user.click(semanticRadio);
    expect(semanticRadio).toBeChecked();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(
      screen.getByText(/Keyword relevance threshold is not used in pure cosine similarity mode/i),
    ).toBeInTheDocument();

    const minSimSlider = screen.getByLabelText(/Min Cosine Similarity/i);
    fireEvent.change(minSimSlider, { target: { value: '0.65' } });
    expect(screen.getByText('65% / 0.65')).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: /Save changes/i });
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    await waitFor(() => {
      expect(admin.updateSearchSettings).toHaveBeenCalledWith({
        search_mode: 'semantic',
        min_similarity: 0.65,
        min_keyword_relevance: 0.15,
        default_top_k: 5,
      });
    });

    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    const engineSection = screen.getByLabelText('Active Vector Engine');
    expect(within(engineSection).getByText('admin@example.com')).toBeInTheDocument();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(saveBtn).toBeDisabled();
  });

  it('resets search settings to defaults when clicking Reset to defaults', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.getSearchSettings).mockResolvedValue({
      ...INITIAL_SETTINGS,
      search_mode: 'keyword',
      min_similarity: 0.7,
      default_top_k: 10,
      updated_at: '2026-12-25T20:00:00Z',
      updated_by: 'admin@example.com',
      is_default: false,
    });
    vi.mocked(admin.resetSearchSettings).mockResolvedValue(INITIAL_SETTINGS);

    renderPage();

    const keywordRadio = await screen.findByRole('radio', { name: /Keyword \(BM25\)/i });
    expect(keywordRadio).toBeChecked();
    expect(
      screen.getByText(/Cosine similarity threshold is not used in keyword-only \(BM25\) mode/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Reset to defaults/i }));

    await waitFor(() => {
      expect(admin.resetSearchSettings).toHaveBeenCalledTimes(1);
    });

    expect(await screen.findByText('Defaults restored')).toBeInTheDocument();
    expect(
      screen.getByRole('radio', { name: /Hybrid \(Cosine Similarity \+ Keyword RRF\)/i }),
    ).toBeChecked();
    expect(screen.getByText('Using environment defaults')).toBeInTheDocument();
  });
});
