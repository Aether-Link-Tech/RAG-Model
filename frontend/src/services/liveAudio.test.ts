import { describe, expect, it } from 'vitest';
import {
  SentenceSplitter,
  VadMachine,
  cleanForSpeech,
  concatPcm,
  encodeWav,
  looksLikeEcho,
  resample,
  unstreamedAnswer,
} from './liveAudio';

const FRAME_MS = 20;

function feed(vad: VadMachine, rms: number, ms: number, outRms = 0): string[] {
  const events: string[] = [];
  for (let t = 0; t < ms; t += FRAME_MS) {
    const e = vad.push(rms, FRAME_MS, outRms);
    if (e !== 'none') events.push(e);
  }
  return events;
}

describe('VadMachine', () => {
  it('detects an utterance: start after speech, end after silence', () => {
    const vad = new VadMachine();
    expect(feed(vad, 0.002, 1000)).toEqual([]); // quiet room
    const speech = feed(vad, 0.12, 800);
    expect(speech).toContain('start');
    const silence = feed(vad, 0.002, 900);
    expect(silence).toContain('end');
    expect(vad.isSpeaking).toBe(false);
  });

  it('drops a short click as a misfire instead of an utterance', () => {
    const vad = new VadMachine();
    feed(vad, 0.002, 500);
    const events = [...feed(vad, 0.2, 160), ...feed(vad, 0.002, 900)];
    expect(events).toContain('start');
    expect(events).toContain('misfire');
    expect(events).not.toContain('end');
  });

  it('while the agent speaks, ignores its echo but still hears you at normal speaking level', () => {
    const vad = new VadMachine();
    feed(vad, 0.002, 500);
    vad.barge = true;
    // residual echo after Chrome's echo canceller, agent output at 0.2: never an interruption
    expect(feed(vad, 0.03, 2000, 0.2)).not.toContain('start');
    // you talking (double talk turns you down a little): clear speech for > 220 ms interrupts
    expect(feed(vad, 0.08, 300, 0.2)).toContain('start');
  });

  it('ignores everything while muted', () => {
    const vad = new VadMachine();
    vad.muted = true;
    expect(feed(vad, 0.3, 1000)).not.toContain('start');
  });

  it('adapts the noise floor to a noisy room so steady noise does not count as speech', () => {
    const vad = new VadMachine();
    feed(vad, 0.012, 15000); // fan noise
    expect(vad.noiseFloor).toBeGreaterThan(0.009);
    expect(feed(vad, 0.012, 1000)).not.toContain('start');
    expect(feed(vad, 0.15, 400)).toContain('start');
  });
});

describe('VadMachine echo handling (agent speaking)', () => {
  it('does not take loud echo of the agent for you, and learns how strong the echo is', () => {
    const vad = new VadMachine();
    feed(vad, 0.002, 500);
    vad.barge = true;
    // no echo canceller: agent output 0.2 reaches the mic at 0.06, well above the speech threshold
    expect(feed(vad, 0.06, 3000, 0.2)).not.toContain('start');
    expect(vad.coupling).toBeLessThan(0.45);
    expect(vad.coupling).toBeGreaterThan(0.25);
  });

  it('still hears you talking over the agent once the echo level is known', () => {
    const vad = new VadMachine();
    feed(vad, 0.002, 500);
    vad.barge = true;
    feed(vad, 0.06, 3000, 0.2); // learn the echo (~0.3 coupling)
    // your voice on top of the echo: well above 2 x the echo level
    expect(feed(vad, 0.3, 400, 0.2)).toContain('start');
  });

  it('starts cautious: before learning, echo at the output level never interrupts', () => {
    const vad = new VadMachine();
    feed(vad, 0.002, 500);
    vad.barge = true;
    expect(feed(vad, 0.2, 400, 0.2)).not.toContain('start');
  });

  it('uses the normal rules when the agent is silent', () => {
    const vad = new VadMachine();
    feed(vad, 0.002, 500);
    vad.barge = true;
    expect(feed(vad, 0.15, 400, 0)).toContain('start');
  });
});

describe('looksLikeEcho', () => {
  const spoken =
    'Provenics is a supply chain provenance platform. It records every step of a product on a ledger. Contact support to start a claim.';

  it("recognises the agent's own words picked up by the microphone", () => {
    expect(looksLikeEcho('Provenics is a supply chain provenance platform', spoken)).toBe(true);
    expect(looksLikeEcho('records every step of a product', spoken)).toBe(true);
    expect(looksLikeEcho('Contact support to start.', spoken)).toBe(true);
  });

  it('does not mistake a follow-up that reuses words from the answer for echo', () => {
    expect(looksLikeEcho('Tell me more about Provenics', spoken)).toBe(false);
    expect(looksLikeEcho('who started Provenics and what does it cost', spoken)).toBe(false);
    expect(looksLikeEcho('is the ledger public for every product', spoken)).toBe(false);
    expect(looksLikeEcho('what about enterprise customers', spoken)).toBe(false);
  });

  it('handles short and empty input safely', () => {
    expect(looksLikeEcho('Provenics', spoken)).toBe(false);
    expect(looksLikeEcho('stop', spoken)).toBe(false);
    expect(looksLikeEcho('', spoken)).toBe(false);
    expect(looksLikeEcho('anything at all here', '')).toBe(false);
  });
});

describe('SentenceSplitter', () => {
  it('emits sentences as tokens stream in and the rest on flush', () => {
    const s = new SentenceSplitter();
    const out: string[] = [];
    for (const tok of ['The refund ', 'period is 14 days', '. Contact ', 'support to start', ' a claim. Thanks']) {
      out.push(...s.push(tok));
    }
    expect(out).toEqual(['The refund period is 14 days.', 'Contact support to start a claim.']);
    expect(s.flush()).toEqual(['Thanks']);
  });

  it('joins very short sentences with the next one', () => {
    const s = new SentenceSplitter();
    expect(s.push('Yes. The contract ends in May. ')).toEqual(['Yes. The contract ends in May.']);
  });

  it('removes citation markers and markdown before speaking', () => {
    const s = new SentenceSplitter();
    expect(s.push('**Refunds** take 14 days [1][2]. ')).toEqual(['Refunds take 14 days.']);
  });

  it('breaks a very long run-on sentence at a comma', () => {
    const s = new SentenceSplitter();
    const long = `${'word '.repeat(30)}, ${'more '.repeat(30)}`;
    const out = s.push(long);
    expect(out.length).toBe(1);
    expect(out[0].length).toBeLessThanOrEqual(221);
  });
});

describe('unstreamedAnswer', () => {
  const noInfo = 'The uploaded documents do not contain enough information to answer this question.';

  it('speaks an answer that arrived whole, with no streamed words', () => {
    expect(unstreamedAnswer('', noInfo)).toBe(noInfo);
    expect(unstreamedAnswer('  \n', `  ${noInfo} `)).toBe(noInfo);
  });

  it('adds nothing when the answer was streamed (already spoken)', () => {
    expect(unstreamedAnswer('Paris is the capital.', 'Paris is the capital [1].')).toBe('');
  });

  it('speaks nothing for an empty answer', () => {
    expect(unstreamedAnswer('', '   ')).toBe('');
  });
});

describe('cleanForSpeech', () => {
  it('strips links, citations and markdown symbols', () => {
    expect(cleanForSpeech('See [the policy](http://x) and `code` [3, 4].')).toBe('See the policy and code.');
    expect(cleanForSpeech('## Title\n- item')).toBe('Title - item');
  });
});

describe('audio utilities', () => {
  it('encodes 16-bit mono WAV with a valid header', async () => {
    const blob = encodeWav(new Float32Array([0, 0.5, -0.5, 1]), 16000);
    const view = new DataView(await blob.arrayBuffer());
    const tag = (o: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(o + i)));
    expect(tag(0)).toBe('RIFF');
    expect(tag(8)).toBe('WAVE');
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(8);
    expect(view.getInt16(44 + 6, true)).toBe(32767);
    expect(blob.type).toBe('audio/wav');
  });

  it('resamples 48 kHz to 16 kHz', () => {
    const out = resample(new Float32Array(48000), 48000, 16000);
    expect(out.length).toBe(16000);
  });

  it('joins carried audio with new audio', () => {
    expect(Array.from(concatPcm(new Float32Array([1, 2]), new Float32Array([3])))).toEqual([1, 2, 3]);
    expect(Array.from(concatPcm(null, new Float32Array([3])))).toEqual([3]);
  });
});
