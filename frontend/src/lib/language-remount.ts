// A change of language remounts the app under the new messages (i18n.tsx).
// While that remount is under way, what is open, the phone's drawer among
// it, carries itself over instead of closing, so a visitor switching
// languages in the drawer stays where they were.

let remounting = false

export function beginLanguageRemount() {
  remounting = true
}

export function endLanguageRemount() {
  remounting = false
}

/** Whether an unmount is the remount for a change of language. */
export function isLanguageRemount() {
  return remounting
}
