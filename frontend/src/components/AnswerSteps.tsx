import { Check, Loader2 } from 'lucide-react';

// The steps the server reports while it works, in order.
const STEPS = [
  { id: 'routing', now: 'Understanding your question…', done: 'Understood your question' },
  { id: 'searching', now: 'Searching your documents…', done: 'Searched your documents' },
  { id: 'generating', now: 'Writing answer…', done: 'Answer written' },
];

/** What is happening while an answer is on its way: finished steps get a tick. */
export default function AnswerSteps({ stage }: { stage?: string }) {
  const found = STEPS.findIndex((step) => step.id === stage);
  // No step yet: the first thing to show is the search. An unknown step gets a general label.
  const current = stage && found === -1 ? -1 : stage ? found : 1;

  return (
    <div className="answer-steps" role="status">
      {current === -1 ? (
        <div className="answer-step answer-step--now">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          Thinking…
        </div>
      ) : (
        STEPS.slice(stage ? 0 : 1, current + 1).map((step) => {
          const active = step.id === STEPS[current].id;
          return (
            <div key={step.id} className={`answer-step${active ? ' answer-step--now' : ''}`}>
              {active ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Check size={14} aria-hidden="true" />
              )}
              {active ? step.now : step.done}
            </div>
          );
        })
      )}
      <span className="answer-steps__line" aria-hidden="true" />
      <span className="answer-steps__line" aria-hidden="true" />
    </div>
  );
}
