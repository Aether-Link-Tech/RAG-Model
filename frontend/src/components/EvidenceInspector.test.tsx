import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EvidenceInspector from './EvidenceInspector';
import type { ChatSource } from '../types';

const source = (over: Partial<ChatSource> = {}): ChatSource => ({
  marker: 2,
  document_id: 'd1',
  document_name: 'Handbook.pdf',
  page: 4,
  section: 'Annual leave',
  source_type: 'text',
  text: 'Leave rules apply to all staff. Employees get 20 days of paid leave. Unused days expire.',
  highlight: 'Employees get 20 days of paid leave.',
  score: 0.876,
  ...over,
});

/** A citation button that opens the inspector, like the chat page. */
function Harness({ initial = source() }: { initial?: ChatSource }) {
  const [open, setOpen] = useState<ChatSource | null>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(initial)}>
        Show source 2
      </button>
      <EvidenceInspector source={open} onClose={() => setOpen(null)} />
    </>
  );
}

describe('EvidenceInspector', () => {
  it('renders nothing when no citation is open', () => {
    render(<EvidenceInspector source={null} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens from a citation with document name, page, section and the passage', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: /show source 2/i }));

    const dialog = screen.getByRole('dialog', { name: /handbook\.pdf/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText('4')).toBeInTheDocument();
    expect(within(dialog).getByText('Annual leave')).toBeInTheDocument();
    expect(within(dialog).getByText('88%')).toBeInTheDocument();
    expect(within(dialog).getByText(/Leave rules apply to all staff\./)).toBeInTheDocument();
  });

  it('highlights only the supporting sentence inside the passage', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: /show source 2/i }));

    const marks = screen.getByRole('dialog').querySelectorAll('mark.source-highlight');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent('Employees get 20 days of paid leave.');
  });

  it('shows the passage without a highlight when the sentence is not found', async () => {
    render(<Harness initial={source({ highlight: 'not in the passage' })} />);
    await userEvent.click(screen.getByRole('button', { name: /show source 2/i }));
    expect(screen.getByRole('dialog').querySelector('mark')).toBeNull();
    expect(screen.getByText(/Unused days expire\./)).toBeInTheDocument();
  });

  it('shows placeholders for a missing page or section and flags OCR text', async () => {
    render(<Harness initial={source({ page: null, section: null, source_type: 'ocr' })} />);
    await userEvent.click(screen.getByRole('button', { name: /show source 2/i }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByText('—')).toHaveLength(2);
    expect(within(dialog).getByText(/extracted from an image via ocr/i)).toBeInTheDocument();
  });

  it('closes with the close button and returns focus to the citation', async () => {
    render(<Harness />);
    const citation = screen.getByRole('button', { name: /show source 2/i });
    await userEvent.click(citation);

    await userEvent.click(screen.getByRole('button', { name: /close evidence/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(citation).toHaveFocus();
  });

  it('closes with Escape and returns focus to the citation', async () => {
    render(<Harness />);
    const citation = screen.getByRole('button', { name: /show source 2/i });
    await userEvent.click(citation);
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(citation).toHaveFocus();
  });

  it('closes when the backdrop is clicked', async () => {
    const { baseElement } = render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: /show source 2/i }));
    await userEvent.click(baseElement.querySelector('.evidence-backdrop') as HTMLElement);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders Open document button only when canOpenViewer is true and calls onOpenViewer', async () => {
    const onOpenViewer = vi.fn();
    render(
      <EvidenceInspector
        source={source({ page: 4 })}
        onClose={vi.fn()}
        canOpenViewer
        onOpenViewer={onOpenViewer}
      />,
    );

    const openBtn = screen.getByRole('button', { name: /open document \(p\. 4\)/i });
    await userEvent.click(openBtn);
    expect(onOpenViewer).toHaveBeenCalledWith(expect.objectContaining({ document_id: 'd1', page: 4 }));
  });
});
