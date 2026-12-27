import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WAIT_CUES } from '../../utils/robotReplyWait';
import { MobileRobotScreen } from './MobileRobotScreen';
import { RobotProcessing } from './RobotFace';

function mobile(props) {
  const html = renderToStaticMarkup(createElement(MobileRobotScreen, props));
  return html.match(/<main[\s\S]*?<\/main>/)?.[0];
}

function expectWaiting(html, label = 'Đang xử lý…') {
  expect(html).toContain('robot-face-processing');
  expect(html).toContain('animate-spin');
  expect(html).toContain('role="status"');
  expect(html).toContain(label);
  expect(html).not.toMatch(/robot-face-(speaking|listening|welcome|happy)|Chạm hoặc nói|Touch or speak/);
  expect(html).not.toContain(WAIT_CUES['vi-VN']);
  expect(html).not.toContain(WAIT_CUES['en-US']);
  expect(html).not.toContain('302 towels');
}

describe('robot processing screen', () => {
  it('keeps the same spinner while transcribing, requesting chat, playing the cue and preparing the answer', () => {
    const states = [
      { currentState: 'RT-03', isTranscribing: true, isListening: true, transcript: '302 towels' },
      { isProcessing: true },
      { currentState: 'RT-04', isSpeaking: true, isSpeechActive: true, faceMode: 'happy' },
      { currentState: 'RT-04' },
      { currentState: 'RT-02', isSpeechPending: true, isSpeechActive: true },
    ];
    const frames = states.map(state => mobile({
      aiResponseText: WAIT_CUES['vi-VN'], spokenSubtitle: '302 towels', ...state,
    }));
    for (const frame of frames) expectWaiting(frame);
    expect(new Set(frames).size).toBe(1);
  });

  it('hides the English cue and workflow subtitle too', () => {
    expectWaiting(mobile({
      language: 'English', isProcessing: true, isSpeaking: true, spokenSubtitle: WAIT_CUES['en-US'],
    }), 'Processing…');
  });

  it('keeps the text fallback after an audio failure and does not invite input during uncaptioned speech', () => {
    expect(mobile({ aiResponseText: 'Wi-Fi miễn phí.' })).toContain('Wi-Fi miễn phí.');
    const speech = mobile({ isSpeaking: true, isSpeechActive: true });
    expect(speech).toContain('robot-face-speaking');
    expect(speech).not.toContain('Chạm hoặc nói');
  });

  it('uses the status alone on the desktop layout', () => {
    expectWaiting(renderToStaticMarkup(createElement(RobotProcessing, { isEn: false })));
  });

  it('returns to the regular face and captions on playback, then to the idle prompt', () => {
    const answer = mobile({ isSpeaking: true, isSpeechActive: true, aiResponseText: 'Wi-Fi miễn phí.' });
    expect(answer).toContain('robot-face-speaking');
    expect(answer).toContain('Wi-Fi miễn phí.');
    expect(answer).not.toContain('Đang xử lý');
    expect(mobile({})).toContain('Chạm hoặc nói');
  });
});
