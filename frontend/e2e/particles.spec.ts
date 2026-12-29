import { expect, test } from '@playwright/test'

import { fitParticles } from '../src/lib/particles.ts'

// The particle a name takes, by the sound it ends in; both are left where the
// spelling does not say. That the pages use them is in the tests of each.
for (const [written, fitted] of [
  ['은하 마을이(가)', '은하 마을이'],
  ['은하이(가)', '은하가'],
  ['우리 (서울)이(가)', '우리 (서울)이'],
  ['Mastodon이(가)', 'Mastodon이'],
  ['eunha이(가)', 'eunha가'],
  ['모임 2이(가)', '모임 2가'],
  ['Space이(가)', 'Space이(가)'],
  ['나루 소셜을(를)', '나루 소셜을'],
  ['은하을(를)', '은하를'],
  ['나루 소셜(으)로', '나루 소셜로'],
  ['은하(으)로', '은하로'],
  ['우리 모임(으)로', '우리 모임으로'],
  ['모임 7(으)로', '모임 7로'],
  ['Mastodon(으)로', 'Mastodon으로'],
  ['Space(으)로', 'Space(으)로'],
]) {
  test(`${written} is ${fitted}`, () => {
    expect(fitParticles(written)).toBe(fitted)
  })
}
