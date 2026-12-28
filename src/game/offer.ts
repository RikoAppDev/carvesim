/** What a raised hand does for a prompt that was written for keys. */
export type Offer = 'interact' | 'feet' | 'way' | '';

export interface HandPrompt {
  text: string | null;
  act: Offer;
}

const none: HandPrompt = { text: null, act: '' };

/**
 * The hand has one meaning at a time, so of several keys the most useful one stays: the walk back to the run before
 * taking off the skis. `onFoot` = the skis are in the hands.
 */
export function handPrompt(prompt: string | null, onFoot: boolean): HandPrompt {
  if (!prompt) return none;
  const parts = [...prompt.matchAll(/\[([^\]]+)\]\s*([^[]+)/g)].map((m) => ({ key: m[1].trim(), text: m[2].trim() }));
  if (!parts.length) return { text: prompt, act: '' };
  const lift = parts.find((p) => p.key === 'E');
  // From three metres nobody reads the name of the lift, and it stands on the station anyway.
  if (lift) return { text: `[hand] ${lift.text.split(':')[0]}`, act: 'interact' };
  const way = parts.find((p) => p.key.endsWith(' F'));
  if (way) return { text: `[hand] ${way.text}`, act: 'way' };
  const feet = parts.find((p) => p.key === 'F');
  return feet && onFoot ? { text: `[hand] ${feet.text}`, act: 'feet' } : none;
}
