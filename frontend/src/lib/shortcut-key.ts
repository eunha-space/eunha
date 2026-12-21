// The key a keyboard shortcut reads from a keydown. That is `event.key` when
// it is printable ASCII or a named key such as Enter, so a Dvorak or AZERTY
// layout keeps its own letters. Under any other input source, such as 두벌식
// Hangul (ㅓ for J), Cyrillic or kana, or while an input method holds the key
// (`Process`), it is the key a US layout has at the same place, from
// `event.code`, so the shortcuts work without switching to English first.
export function shortcutKey(event: KeyboardEvent): string {
  const { key, code, shiftKey } = event
  if (/^[\x20-\x7e]$/.test(key)) return key
  if (key.length > 1 && key !== 'Process' && key !== 'Unidentified' && key !== 'Dead') return key
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return shiftKey ? letter[1] : letter[1].toLowerCase()
  const digit = /^Digit(\d)$/.exec(code)
  if (digit && !shiftKey) return digit[1]
  const punctuation = US_PUNCTUATION[code]
  if (punctuation) return punctuation[shiftKey ? 1 : 0]
  return key
}

const US_PUNCTUATION: Record<string, [string, string]> = {
  Slash: ['/', '?'],
  Period: ['.', '>'],
  Comma: [',', '<'],
  Semicolon: [';', ':'],
  Quote: ["'", '"'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Backslash: ['\\', '|'],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  Backquote: ['`', '~'],
}
