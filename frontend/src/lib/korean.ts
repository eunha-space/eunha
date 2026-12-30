// How a post's Korean is broken into lines.

/** Enough of a post, its markup included, to tell what it is written in. */
const SAMPLE = 20_000

/**
 * Whether text, or a post's HTML, is mainly Korean: it has more Hangul than
 * Chinese characters and kana together. Read from the text, as many posts say
 * they are in a language they are not.
 */
export function mainlyKorean(text: string): boolean {
  const sample = text.slice(0, SAMPLE)
  const hangul = sample.match(/\p{Script=Hangul}/gu)?.length ?? 0
  if (!hangul) return false
  const others = sample.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0
  return hangul > others
}

/**
 * The classes that break Korean between words, where it has spaces, rather
 * than between any two syllables, as browsers do. A word longer than its line
 * (a URL, a run of ㅋㅋㅋ) still breaks anywhere. Chinese and Japanese, which
 * have no spaces, would break only at punctuation, so they break as usual,
 * even where the interface is in Korean and keeps its own words whole. In any
 * language a word longer than its line breaks, rather than widen what it is in
 * past the side of a phone (*Pages that move one way at a time* in
 * docs/contributing/index.md).
 */
export const koreanBreaks = (text: string): string =>
  mainlyKorean(text) ? 'break-keep wrap-anywhere' : '[word-break:normal] wrap-anywhere'
