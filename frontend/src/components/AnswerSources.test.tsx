import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AnswerSources from './AnswerSources';
import AnswerSteps from './AnswerSteps';
import type { ChatSource } from '../types';

const source = (over: Partial<ChatSource>): ChatSource => ({
  marker: 1,
  document_id: 'd1',
  document_name: 'Handbook.pdf',
  page: 2,
  section: null,
  source_type: 'text',
  text: 'Staff receive 20 days of leave.',
  score: 0.914,
  ...over,
});

describe('AnswerSources', () => {
  it('shows the page and match of every source, and opens the one you click', async () => {
    const onOpen = vi.fn();
    render(
      <AnswerSources
        defaultOpen
        onOpen={onOpen}
        sources={[source({}), source({ marker: 2, document_name: 'Policy.docx', page: null, section: 'Requests' })]}
      />,
    );
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByText('Requests')).toBeInTheDocument();
    expect(screen.getAllByText('91%')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Open source 2: Policy.docx' }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ marker: 2 }));
  });

  it('hides and shows the cards', async () => {
    render(<AnswerSources defaultOpen={false} onOpen={vi.fn()} sources={[source({})]} />);
    const toggle = screen.getByRole('button', { name: 'Show 1 source' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide 1 source' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows nothing for an answer without sources', () => {
    const { container } = render(<AnswerSources defaultOpen onOpen={vi.fn()} sources={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('AnswerSteps', () => {
  it('ticks off finished steps and names the current one', () => {
    render(<AnswerSteps stage="generating" />);
    expect(screen.getByText('Searched your documents')).toBeInTheDocument();
    expect(screen.getByText('Writing answer…')).toBeInTheDocument();
  });

  it('has a general label for a step it does not know', () => {
    render(<AnswerSteps stage="something-new" />);
    expect(screen.getByText('Thinking…')).toBeInTheDocument();
  });
});
