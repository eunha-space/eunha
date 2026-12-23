import { extractUrlsWithIndices, Extractor } from '@agulbra/uts58'

const extractor = new Extractor()
const remoteMention = /(?<![/\p{L}\p{N}_])@([a-z0-9_]+(?:[a-z0-9_.-]*[a-z0-9_])?)@([^\s@/<>?#]+)/giu

function replaceUrls(text: string, replacement: string) {
  const urls = extractUrlsWithIndices(text, { extractUrlsWithoutProtocol: false })
  for (const { indices: [start, end] } of urls.reverse()) {
    text = text.slice(0, start) + replacement + text.slice(end)
  }
  return text
}

function shortenRemoteMentions(text: string) {
  return text.replace(remoteMention, (mention, username: string, host: string) => {
    const domain = host.replace(/[.,;:!?)\]}'"`]+$/, '')
    if (!extractor.isPlausibleHost(domain)) return mention
    return `@${username}` + host.slice(domain.length)
  })
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function countGraphemes(text: string) {
  return Array.from(graphemes.segment(text)).length
}

export function countPostCharacters(text: string, warning = '', urlLength = 23) {
  const countable = text.trim() ? shortenRemoteMentions(replaceUrls(text, 'x'.repeat(urlLength))) : ''
  return countGraphemes(warning + countable)
}
