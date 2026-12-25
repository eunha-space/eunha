// Korean particles after a name put into a message. Which of a pair follows
// depends on whether the name's last sound is a consonant, so a translation
// writes both, `{name}이(가)`, and this leaves the one that fits. Where the
// spelling does not settle the sound (an English name ending in "k" or "e"),
// both stay, as Korean writes a name it cannot know.

// Digits read out in Korean that end in a consonant, 영, 삼 and 육, and in ㄹ,
// 일, 칠 and 팔.
const CONSONANT_DIGITS = '036'
const RIEUL_DIGITS = '178'

// ㄹ's place among the final consonants of a Hangul syllable.
const RIEUL = 8

type Ending = 'vowel' | 'rieul' | 'consonant'

/**
 * The sound a word ends in, or null if it cannot be told. ㄹ is apart from the
 * other consonants for `(으)로`, which it takes as a vowel does: 서울로.
 */
function ending(word: string): Ending | null {
  const last = word.normalize('NFC').match(/[\p{L}\p{N}](?=[^\p{L}\p{N}]*$)/u)?.[0].toLowerCase()
  if (!last) return null
  if (last >= '가' && last <= '힣') {
    const final = (last.charCodeAt(0) - 0xac00) % 28
    return final === 0 ? 'vowel' : final === RIEUL ? 'rieul' : 'consonant'
  }
  if (last >= '0' && last <= '9') {
    return CONSONANT_DIGITS.includes(last) ? 'consonant' : RIEUL_DIGITS.includes(last) ? 'rieul' : 'vowel'
  }
  if ('aiouy'.includes(last)) return 'vowel'
  if (last === 'l') return 'rieul'
  if ('mn'.includes(last)) return 'consonant'
  return null
}

/** `text` with each `이(가)`, `을(를)` and `(으)로` in it made the one that fits. */
export function fitParticles(text: string): string {
  return text.replace(/이\(가\)|을\(를\)|\(으\)로/g, (both, at: number) => {
    const sound = ending(text.slice(0, at))
    if (sound === null) return both
    if (both === '(으)로') return sound === 'consonant' ? '으로' : '로'
    return sound === 'vowel' ? both[2] : both[0]
  })
}
