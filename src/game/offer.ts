/** What a raised hand does for a prompt that was written for keys. */
export type Offer = 'interact' | 'feet' | '';

export interface HandPrompt {
  text: string | null;
  act: Offer;
}

const none: HandPrompt = { text: null, act: '' };

/**
 * The hand has one meaning at a time, so of several keys the most useful one stays: the lift or the way to the run
 * before taking off the skis. `onFoot` = the skis are in the hands.
 */
export function handPrompt(prompt: string | null, onFoot: boolean): HandPrompt {
  if (!prompt) return none;
  const parts = [...prompt.matchAll(/\[([^\]]+)\]\s*([^[]+)/g)].map((m) => ({ key: m[1].trim(), text: m[2].trim() }));
  if (!parts.length) return { text: prompt, act: '' };
  const first = parts.find((p) => p.key === 'E');
  // From three metres nobody reads the name of the lift, and it stands on the station anyway.
  if (first) return { text: `[hand] ${first.text.split(':')[0]}`, act: 'interact' };
  const feet = parts.find((p) => p.key === 'F');
  return feet && onFoot ? { text: `[hand] ${feet.text}`, act: 'feet' } : none;
}
