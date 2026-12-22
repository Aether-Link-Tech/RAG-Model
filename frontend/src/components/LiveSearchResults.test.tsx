// FR-097 live search in the sidebar (AL-408 search as you type, AL-409 open a result).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import WorkspaceSidebar from './WorkspaceSidebar';
import { highlight } from './LiveSearchResults';
import { LIVE_SEARCH_DEBOUNCE_MS } from '../hooks/useLiveSearch';
import type { LiveSearchHit, LiveSearchResponse } from '../types';

vi.mock('../services/searchService', () => ({ liveSearch: vi.fn() }));

import { liveSearch } from '../services/searchService';

const hit = (over: Partial<LiveSearchHit>): LiveSearchHit => ({
  document_id: 'd1',
  filename: 'Handbook.pdf',
  visibility: 'private',
  is_owner: true,
  page: 3,
  section: null,
  chunk_index: 4,
  source_type: 'text',
  snippet: 'The employee handbook lists annual leave.',
  text: 'Full passage: the employee handbook lists annual leave and sick days.',
  matched_terms: ['handbook'],
  relevance: 0.8,
  ...over,
});

const response = (results: LiveSearchHit[], message: string | null = null): LiveSearchResponse => ({
  query: 'q',
  mode: 'hybrid',
  took_ms: 12,
  results,
  message,
});

function Where() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderSidebar() {
  const onCloseMobile = vi.fn();
  render(
    <MemoryRouter initialEntries={['/chat']}>
      <WorkspaceSidebar
        user={null}
        collections={[]}
        conversations={[]}
        activeConversationId={null}
        quota={null}
        busyDocsCount={0}
        failedDocsCount={0}
        mobileOpen={false}
        onCloseMobile={onCloseMobile}
        onNewChat={vi.fn()}
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        onOpenAccount={vi.fn()}
        onLogout={vi.fn()}
      />
      <Where />
    </MemoryRouter>,
  );
  return { onCloseMobile, box: screen.getByRole('searchbox', { name: /search in documents/i }) };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(liveSearch).mockResolvedValue(response([hit({})]));
});

describe('live search (FR-097)', () => {
  it('waits until typing pauses and sends only the latest query', async () => {
    const { box } = renderSidebar();
    await userEvent.type(box, 'handb');
    expect(await screen.findByTestId('live-hit')).toHaveTextContent('Handbook.pdf');
    expect(liveSearch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(liveSearch).mock.calls[0][0]).toBe('handb');
  });

  it('does not search for a single letter', async () => {
    const { box } = renderSidebar();
    await userEvent.type(box, 'h');
    await new Promise((resolve) => setTimeout(resolve, LIVE_SEARCH_DEBOUNCE_MS + 100));
    expect(liveSearch).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: /results in documents/i })).not.toBeInTheDocument();
  });

  it('cancels the previous request when the query changes', async () => {
    vi.mocked(liveSearch).mockImplementationOnce(() => new Promise(() => {})); // never answers
    const { box } = renderSidebar();
    await userEvent.type(box, 'hand');
    await waitFor(() => expect(liveSearch).toHaveBeenCalledTimes(1));
    await userEvent.type(box, 'book');
    await waitFor(() => expect(liveSearch).toHaveBeenCalledTimes(2));

    const [firstQuery, firstSignal] = vi.mocked(liveSearch).mock.calls[0];
    expect(firstQuery).toBe('hand');
    expect(firstSignal?.aborted).toBe(true);
    expect(vi.mocked(liveSearch).mock.calls[1][0]).toBe('handbook');
    expect(await screen.findByTestId('live-hit')).toBeInTheDocument();
  });

  it('highlights the matched words in the snippet', async () => {
    const { box } = renderSidebar();
    await userEvent.type(box, 'handb');
    const result = await screen.findByTestId('live-hit');
    expect(within(result).getByText('handbook', { selector: 'mark' })).toBeInTheDocument();
    expect(result).toHaveTextContent('Private · p. 3');
  });

  it('moves through the results with the arrow keys and opens one with Enter', async () => {
    vi.mocked(liveSearch).mockResolvedValue(
      response([hit({}), hit({ document_id: 'd2', filename: 'Notes.txt', page: null })]),
    );
    const { box, onCloseMobile } = renderSidebar();
    await userEvent.type(box, 'notes');
    const results = await screen.findAllByTestId('live-hit');

    await userEvent.keyboard('{ArrowDown}');
    expect(results[0]).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(results[1]).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(box).toHaveFocus();

    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent('/documents/d2/view');
    expect(onCloseMobile).toHaveBeenCalled();
  });

  it('Escape clears the search', async () => {
    const { box } = renderSidebar();
    await userEvent.type(box, 'handb');
    await screen.findByTestId('live-hit');
    await userEvent.keyboard('{Escape}');
    expect(box).toHaveValue('');
    expect(screen.queryByTestId('live-hit')).not.toBeInTheDocument();
  });

  it("opens the owner's PDF in the viewer at the passage's page", async () => {
    const { box } = renderSidebar();
    await userEvent.type(box, 'handb');
    await userEvent.click(await screen.findByTestId('live-hit'));
    expect(screen.getByTestId('location')).toHaveTextContent('/documents/d1/view?page=3');
  });

  it("shows only the passage for another user's public document", async () => {
    vi.mocked(liveSearch).mockResolvedValue(
      response([hit({ document_id: 'p1', filename: 'Policy.pdf', visibility: 'public', is_owner: false })]),
    );
    const { box } = renderSidebar();
    await userEvent.type(box, 'handb');
    const result = await screen.findByTestId('live-hit');
    expect(result).toHaveTextContent('Shared');

    await userEvent.click(result);
    const dialog = await screen.findByRole('dialog', { name: 'Policy.pdf' });
    expect(within(dialog).getByTestId('live-preview')).toHaveTextContent('Full passage: the employee handbook');
    expect(within(dialog).getByText(/belongs to another user/i)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /my documents/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/chat'); // did not navigate
  });

  it('previews an owned file the viewer cannot open (e.g. DOCX)', async () => {
    vi.mocked(liveSearch).mockResolvedValue(response([hit({ filename: 'Plan.docx' })]));
    const { box } = renderSidebar();
    await userEvent.type(box, 'handb');
    await userEvent.click(await screen.findByTestId('live-hit'));
    const dialog = await screen.findByRole('dialog', { name: 'Plan.docx' });
    await userEvent.click(within(dialog).getByRole('button', { name: /go to my documents/i }));
    expect(screen.getByTestId('location')).toHaveTextContent('/documents');
  });

  it('says when nothing matches, and shows the server note next to results', async () => {
    vi.mocked(liveSearch)
      .mockResolvedValueOnce(response([], 'No matching documents.'))
      .mockResolvedValueOnce(response([hit({})], 'Meaning-based search is unavailable right now; showing keyword matches.'));
    const { box } = renderSidebar();
    await userEvent.type(box, 'zzzz');
    expect(await screen.findByText('No matches in your documents.')).toBeInTheDocument();

    await userEvent.clear(box);
    await userEvent.type(box, 'handb');
    expect(await screen.findByText(/showing keyword matches/i)).toBeInTheDocument();
  });

  it('explains when search is unavailable', async () => {
    vi.mocked(liveSearch).mockRejectedValue(
      Object.assign(new Error('x'), { isAxiosError: true, response: { status: 503, data: { detail: 'Search index unavailable' } } }),
    );
    const { box } = renderSidebar();
    await userEvent.type(box, 'handb');
    expect(await screen.findByRole('alert')).toHaveTextContent('Search index unavailable');
  });
});

describe('highlight', () => {
  it('marks every matched word, ignoring case, longest first', () => {
    render(<p data-testid="p">{highlight('Handbook and HANDBOOKS for staff', ['handbook', 'handbooks'])}</p>);
    const marks = screen.getByTestId('p').querySelectorAll('mark');
    expect([...marks].map((mark) => mark.textContent)).toEqual(['Handbook', 'HANDBOOKS']);
  });

  it('treats special characters in terms as text', () => {
    render(<p data-testid="p">{highlight('Version v1.5 (beta)', ['v1.5'])}</p>);
    expect(screen.getByTestId('p').querySelector('mark')?.textContent).toBe('v1.5');
  });
});
