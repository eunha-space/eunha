// Korean particles after a name put into a message. Which of a pair follows
// depends on whether the name's last sound is a consonant, so a translation
// writes both, `{name}이(가)`, and this leaves the one that fits. Where the
// spelling does not settle the sound (an English name ending in "k" or "e"),
// both stay, as Korean writes a name it cannot know.

// Digits read out in Korean that end in a consonant: 영, 일, 삼, 육, 칠, 팔.
const CONSONANT_DIGITS = '013678'

/** Whether a word ends in a consonant's sound, or null if it cannot be told. */
function endsInConsonant(word: string): boolean | null {
  const last = word.normalize('NFC').match(/[\p{L}\p{N}](?=[^\p{L}\p{N}]*$)/u)?.[0].toLowerCase()
  if (!last) return null
  if (last >= '가' && last <= '힣') return (last.charCodeAt(0) - 0xac00) % 28 !== 0
  if (last >= '0' && last <= '9') return CONSONANT_DIGITS.includes(last)
  if ('aiouy'.includes(last)) return false
  if ('lmn'.includes(last)) return true
  return null
}

/** `text` with each `이(가)` and `을(를)` in it made the one that fits. */
export function fitParticles(text: string): string {
  return text.replace(/이\(가\)|을\(를\)/g, (both, at: number) => {
    const consonant = endsInConsonant(text.slice(0, at))
    if (consonant === null) return both
    return consonant ? both[0] : both[2]
  })
}
