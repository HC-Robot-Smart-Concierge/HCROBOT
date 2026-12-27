import { useEffect, useMemo, useState } from 'react';

// Estimate sentence boundaries from the real clip length. VieNeu returns no word timestamps.
export function sentenceOffsets(sentences, durationMs) {
  const weights = sentences.map(sentence => sentence.trim().split(/\s+/).length + 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let elapsed = 0;
  return weights.map(weight => {
    const offset = elapsed;
    elapsed += durationMs * weight / total;
    return offset;
  });
}

export function useSpeechCaption(fullText, isSpeaking, timing) {
  const sentences = useMemo(() => String(fullText || '').trim()
    .split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean), [fullText]);
  const [currentIndex, setCurrentIndex] = useState(0);

  useEffect(() => {
    if (!isSpeaking) return;
    setCurrentIndex(0);
    if (!timing?.durationMs || sentences.length < 2) return;
    const offsets = sentenceOffsets(sentences, timing.durationMs);
    const timers = offsets.slice(1).map((offset, index) =>
      setTimeout(() => setCurrentIndex(index + 1), Math.max(0, timing.startedAt + offset - performance.now())));
    return () => timers.forEach(clearTimeout);
  }, [sentences, timing, isSpeaking]);

  const activeSentence = timing?.durationMs ? sentences[currentIndex] || sentences[0] : fullText;
  return { sentences, currentIndex, activeSentence };
}
