import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DragDropProvider, KeyboardSensor, PointerSensor } from '@dnd-kit/react'
import { PointerActivationConstraints } from '@dnd-kit/dom'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { arrayMove } from '@dnd-kit/helpers'
import { ArrowLeft, Camera, ChevronRight, GripVertical, ImagePlus, Trash2 } from 'lucide-react'

import type { mastodon } from '@/masto.ts'
import {
  createFeaturedTag,
  deleteFeaturedTag,
  deleteProfileAvatar,
  deleteProfileHeader,
  getFeaturedTags,
  getFeaturedTagSuggestions,
  updateAccountImages,
  updateAccountProfile,
} from '@/api.ts'
import { ConfirmDialog, discardChanges } from '@/components/confirm.tsx'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { useSeen, useStillPage } from '@/hooks/use-still-page.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { LinesSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { hasCustomAvatar, hasCustomHeader, type ImageKind } from '@/lib/profile-images.ts'

// Limits mirror Mastodon's server-side validations (app/models/account.rb,
// app/models/featured_tag.rb): display name ≤ 40, note ≤ 500, custom fields of
// ≤ 255 chars each, and ≤ 10 featured hashtags. It takes 4 custom fields;
// eunha takes 10 (`PROFILE_FIELDS_LIMIT` in src/accounts.rs).
const DISPLAY_NAME_MAX = 40
const NOTE_MAX = 500
const FIELD_MAX = 10
const FIELD_CHARS = 255
const FEATURED_TAG_MAX = 10

export type EditField = { name: string; value: string }
// A row of the editor: `id` keeps a row itself, not its place, as the one
// being dragged, so that reordering does not hand one row's inputs another's.
type FieldRow = EditField & { id: number }

const asRows = (rows: EditField[]) => JSON.stringify(rows.map(({ name, value }) => [name, value]))

let nextFieldRowId = 0
const fieldRow = (field: EditField): FieldRow => ({ ...field, id: nextFieldRowId++ })

// Touch waits a moment before a drag, so a finger can still scroll the form.
const fieldSensors = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === 'touch'
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
  }),
  KeyboardSensor,
]

// One metadata row, moved by its grip. The order the rows are left in is the
// order Save sends, which is the order the profile shows them in.
function SortableFieldRow({
  row,
  index,
  disabled,
  onChange,
  onRemove,
}: {
  row: FieldRow
  index: number
  disabled: boolean
  onChange: (key: keyof EditField, value: string) => void
  onRemove: () => void
}) {
  const { ref, handleRef, isDragSource } = useSortable({
    id: row.id,
    index,
    disabled,
    transition: { idle: true },
  })
  return (
    <div
      ref={ref}
      className={cn('md:bg-card bg-background flex gap-2 rounded-md', isDragSource && 'shadow-lg')}
    >
      <button
        ref={handleRef}
        type="button"
        disabled={disabled}
        aria-label={t({ id: 'eunha.profile.reorder_field', defaultMessage: 'Move field' })}
        className="text-muted-foreground hover:text-foreground flex w-6 shrink-0 cursor-grab touch-none items-center justify-center active:cursor-grabbing"
      >
        <GripVertical className="size-4" />
      </button>
      {/* One over the other on a phone, where side by side neither shows much. */}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 md:flex-row md:gap-2">
        <Input
          value={row.name}
          maxLength={FIELD_CHARS}
          disabled={disabled}
          onChange={(event) => onChange('name', event.currentTarget.value)}
          placeholder={t({ id: 'account_edit.field_edit_modal.name_label', defaultMessage: 'Label' })}
          className="font-medium md:flex-1 md:font-normal"
        />
        <Input
          value={row.value}
          maxLength={FIELD_CHARS}
          disabled={disabled}
          onChange={(event) => onChange('value', event.currentTarget.value)}
          placeholder={t({ id: 'mastodon.simple_form.labels.account.fields.value', defaultMessage: 'Content' })}
          className="md:flex-1"
        />
      </div>
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled}
        onClick={onRemove}
        aria-label={t({ id: 'eunha.profile.remove_field', defaultMessage: 'Remove field' })}
      >
        <Trash2 />
      </Button>
    </div>
  )
}

// A new picture waiting for Save, or the picture to be taken away; `null`
// leaves the current one as it is.
type ImageChange = { file: File; url: string } | 'remove' | null

// The editor: the header and the avatar at the top, each with one button to
// change it, then the name, the bio and the rest. On a phone it is a page of
// its own, where the links and the hashtags each have one more, so that the
// name and the bio have the room above the keyboard; from `md` it is a window
// with all of it. Nothing is sent until Save, pictures included, but the
// hashtags.
export function ProfileEditModal({
  token,
  account,
  initialDisplayName,
  initialNote,
  initialFields,
  onCancel,
  onSaved,
}: {
  token: string
  account: mastodon.v1.Account
  initialDisplayName: string
  initialNote: string
  initialFields: EditField[]
  onCancel: () => void
  onSaved: (updated: mastodon.v1.AccountCredentials) => void
}) {
  const [displayName, setDisplayName] = useState(initialDisplayName)
  const [note, setNote] = useState(initialNote)
  const [fields, setFields] = useState<FieldRow[]>(() =>
    initialFields.slice(0, FIELD_MAX).map(fieldRow),
  )
  // What is asked for as this opens may come after it: it takes the place of
  // what the member has not changed.
  const [from, setFrom] = useState({ displayName: initialDisplayName, note: initialNote, fields: initialFields })
  if (from.displayName !== initialDisplayName || from.note !== initialNote || from.fields !== initialFields) {
    if (displayName === from.displayName) setDisplayName(initialDisplayName)
    if (note === from.note) setNote(initialNote)
    // The same fields keep their rows, one of which may have the focus.
    if (asRows(fields) === asRows(from.fields.slice(0, FIELD_MAX)) && asRows(initialFields) !== asRows(from.fields)) {
      setFields(initialFields.slice(0, FIELD_MAX).map(fieldRow))
    }
    setFrom({ displayName: initialDisplayName, note: initialNote, fields: initialFields })
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [headerChange, setHeaderChange] = useState<ImageChange>(null)
  const [avatarChange, setAvatarChange] = useState<ImageChange>(null)
  const [cropDraft, setCropDraft] = useState<CropDraft | null>(null)
  const [discarding, setDiscarding] = useState(false)
  // The part that has a phone's screen to itself.
  const [opened, setPart] = useState<'links' | 'hashtags' | null>(null)
  const isPhone = useIsMobile()
  const part = isPhone ? opened : null
  useBackDismiss(part !== null, () => setPart(null), 'form')
  const editor = useRef<HTMLDivElement>(null)
  useStillPage(isPhone)
  useSeen(editor, isPhone)
  const scroller = useRef<HTMLDivElement>(null)
  // Coming back from a part, the page is where it was.
  const wasAt = useRef(0)
  const openPart = (next: 'links' | 'hashtags') => {
    wasAt.current = scroller.current?.scrollTop ?? 0
    setPart(next)
  }
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = part ? 0 : wasAt.current
  }, [part])
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const headerInputRef = useRef<HTMLInputElement>(null)

  // Featured hashtags are managed through their own endpoints and take effect
  // immediately (add/remove), independent of the Save button.
  const [featured, setFeatured] = useState<mastodon.v1.FeaturedTag[] | null>(null)
  const [suggestions, setSuggestions] = useState<mastodon.v1.Tag[]>([])
  const [newTag, setNewTag] = useState('')
  const [tagBusy, setTagBusy] = useState(false)
  const [tagError, setTagError] = useState<string | null>(null)

  useEffect(() => {
    getFeaturedTags(token)
      .then(setFeatured)
      .catch(() => setFeatured([]))
    getFeaturedTagSuggestions(token)
      .then(setSuggestions)
      .catch(() => {})
  }, [token])

  // A staged picture's preview URL lives until it is replaced or the dialog
  // closes.
  const headerUrl = headerChange && headerChange !== 'remove' ? headerChange.url : null
  const avatarUrl = avatarChange && avatarChange !== 'remove' ? avatarChange.url : null
  useEffect(() => () => { if (headerUrl) URL.revokeObjectURL(headerUrl) }, [headerUrl])
  useEffect(() => () => { if (avatarUrl) URL.revokeObjectURL(avatarUrl) }, [avatarUrl])

  const stage = (kind: ImageKind, file: File) => {
    const change = { file, url: URL.createObjectURL(file) }
    if (kind === 'avatar') setAvatarChange(change)
    else setHeaderChange(change)
  }

  const onImageSelected =
    (kind: ImageKind) => (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0] ?? null
      event.currentTarget.value = ''
      if (!file) return
      // A GIF would lose its frames to the canvas, so it goes up uncropped.
      if (file.type === 'image/gif') {
        stage(kind, file)
        return
      }
      setCropDraft({ kind, file, url: URL.createObjectURL(file) })
    }

  const closeCrop = () => {
    if (cropDraft) URL.revokeObjectURL(cropDraft.url)
    setCropDraft(null)
  }

  const shownHeader =
    headerChange === 'remove'
      ? null
      : headerChange
        ? headerChange.url
        : hasCustomHeader(account.header)
          ? account.header
          : null
  // One that does not load can still be taken away.
  const [failedHeader, setFailedHeader] = useState<string | null>(null)
  const shownAvatar =
    avatarChange === 'remove'
      ? undefined
      : avatarChange
        ? avatarChange.url
        : account.avatar

  const setField = (id: number, key: keyof EditField, value: string) =>
    setFields((cur) =>
      cur.map((f) => (f.id === id ? { ...f, [key]: value } : f)),
    )
  const addField = () =>
    setFields((cur) =>
      cur.length >= FIELD_MAX ? cur : [...cur, fieldRow({ name: '', value: '' })],
    )
  const removeField = (id: number) =>
    setFields((cur) => cur.filter((f) => f.id !== id))

  const fieldsChanged = asRows(fields) !== asRows(initialFields.slice(0, FIELD_MAX))
  const changed =
    displayName !== initialDisplayName ||
    note !== initialNote ||
    fieldsChanged ||
    avatarChange !== null ||
    headerChange !== null
  // The close button, the page behind and Escape alike: straight away when
  // there is nothing to lose, else once the member says to.
  const requestClose = () => {
    if (busy) return false
    if (changed) {
      setDiscarding(true)
      return false
    }
    onCancel()
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      // The pictures go first, so the profile update that follows answers
      // with every change, pictures and text alike.
      const files: { avatar?: File; header?: File } = {}
      if (avatarChange && avatarChange !== 'remove') files.avatar = avatarChange.file
      if (headerChange && headerChange !== 'remove') files.header = headerChange.file
      if (files.avatar || files.header) await updateAccountImages(token, files)
      if (avatarChange === 'remove') await deleteProfileAvatar(token)
      if (headerChange === 'remove') await deleteProfileHeader(token)
      // Only fields the member changed are sent, since what is sent replaces
      // them all: one added elsewhere meanwhile, as a sign-in provider adds
      // the link to its page, would go. Drop rows that are blank on both
      // sides, mirroring Mastodon. Send at least one blank row so the server
      // clears fields when all were removed.
      const cleaned = fields
        .map((f) => ({ name: f.name.trim(), value: f.value.trim() }))
        .filter((f) => f.name !== '' || f.value !== '')
      const updated = await updateAccountProfile(token, {
        displayName,
        note,
        ...(fieldsChanged && {
          fieldsAttributes: cleaned.length > 0 ? cleaned : [{ name: '', value: '' }],
        }),
      })
      onSaved(updated)
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  const addTag = async (name: string) => {
    const clean = name.trim().replace(/^#/, '')
    if (!clean || tagBusy) return
    setTagBusy(true)
    setTagError(null)
    try {
      const created = await createFeaturedTag(token, clean)
      setFeatured((cur) =>
        cur ? [created, ...cur.filter((t) => t.id !== created.id)] : [created],
      )
      setNewTag('')
    } catch (e) {
      setTagError(errorMessage(e))
    } finally {
      setTagBusy(false)
    }
  }

  const removeTag = async (id: string) => {
    if (tagBusy) return
    setTagBusy(true)
    setTagError(null)
    try {
      await deleteFeaturedTag(token, id)
      setFeatured((cur) => cur?.filter((t) => t.id !== id) ?? null)
    } catch (e) {
      setTagError(errorMessage(e))
    } finally {
      setTagBusy(false)
    }
  }

  const featuredNames = new Set((featured ?? []).map((t) => t.name.toLowerCase()))
  const openSuggestions = suggestions.filter(
    (t) => !featuredNames.has(t.name.toLowerCase()),
  )
  const atTagLimit = (featured?.length ?? 0) >= FEATURED_TAG_MAX

  const linksTitle = t({ id: 'eunha.profile.links_and_details', defaultMessage: 'Links and details' })
  const hashtagsTitle = t({ id: 'account_edit.featured_hashtags.title', defaultMessage: 'Featured hashtags' })
  const links = (
    <div className="grid gap-3 text-sm md:gap-2">
      <DragDropProvider
        sensors={fieldSensors}
        onDragEnd={(event) => {
          // As the advanced layout's columns: keep the order on screen,
          // unless Escape put the rows back.
          if (event.canceled) return
          const { source } = event.operation
          if (!isSortable(source)) return
          setFields((cur) => arrayMove(cur, source.initialIndex, source.index))
        }}
      >
        {fields.map((field, index) => (
          <SortableFieldRow
            key={field.id}
            row={field}
            index={index}
            disabled={busy}
            onChange={(key, value) => setField(field.id, key, value)}
            onRemove={() => removeField(field.id)}
          />
        ))}
      </DragDropProvider>
      {fields.length < FIELD_MAX && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={addField}
          className="justify-self-start"
        >
          {t({ id: 'account_edit.custom_fields.add_label', defaultMessage: 'Add field' })}
        </Button>
      )}
    </div>
  )
  const hashtags = (
    <div className="grid gap-3 text-sm md:gap-2">
      {featured === null ? (
        <LinesSkeleton count={1} className="w-48" />
      ) : (
        <>
          {featured.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {featured.map((tag) => (
                <li
                  key={tag.id}
                  className="bg-muted flex items-center gap-1 rounded-full px-3 py-1"
                >
                  <span>#{tag.name}</span>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                    disabled={tagBusy}
                    onClick={() => void removeTag(tag.id)}
                    aria-label={t({ id: 'eunha.profile.remove', defaultMessage: 'Remove #{name}' }, { name: tag.name })}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!atTagLimit && (
            <div className="flex gap-2">
              <Input
                value={newTag}
                disabled={tagBusy}
                onChange={(event) => setNewTag(event.currentTarget.value)}
                onKeyDown={(event) => {
                  // The Enter that finishes a Hangul syllable adds nothing.
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault()
                    void addTag(newTag)
                  }
                }}
                placeholder={t({ id: 'eunha.profile.add_a_hashtag', defaultMessage: 'Add a hashtag' })}
                className="flex-1"
              />
              <Button
                variant="outline"
                size="sm"
                disabled={tagBusy || newTag.trim() === ''}
                onClick={() => void addTag(newTag)}
              >
                {t({ id: 'lists.add_member', defaultMessage: 'Add' })}
              </Button>
            </div>
          )}
          {atTagLimit && (
            <p className="text-muted-foreground text-xs">
              {t({ id: 'eunha.profile.featured_tag_limit', defaultMessage: 'You\'ve reached the limit of {count} featured hashtags.' }, { count: FEATURED_TAG_MAX })}
            </p>
          )}
          {!atTagLimit && openSuggestions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {openSuggestions.map((tag) => (
                <button
                  key={tag.name}
                  type="button"
                  className="text-primary text-xs hover:underline disabled:opacity-50"
                  disabled={tagBusy}
                  onClick={() => void addTag(tag.name)}
                >
                  #{tag.name}
                </button>
              ))}
            </div>
          )}
          {tagError && <p className="text-destructive text-xs">{tagError}</p>}
        </>
      )}
    </div>
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return
        // Escape, from a part, goes back as its arrow does.
        if (part) setPart(null)
        else requestClose()
      }}
      back={requestClose}
      kind={isPhone ? 'form' : 'window'}
    >
      <DialogContent fillsPhone showCloseButton={false} className="flex flex-col gap-0 p-0 md:max-h-[90vh] md:max-w-xl md:overflow-hidden">
        <input
          ref={avatarInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={onImageSelected('avatar')}
        />
        <input
          ref={headerInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={onImageSelected('header')}
        />
        <div ref={editor} className="profile-editor flex min-h-0 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b px-2 py-2 md:gap-3 md:px-3">
            {isPhone ? (
              <Button
                variant="ghost"
                size="icon"
                disabled={busy}
                aria-label={t({ id: 'column_back_button.label', defaultMessage: 'Back' })}
                onClick={() => (part ? setPart(null) : requestClose())}
              >
                <ArrowLeft className="size-5" />
              </Button>
            ) : (
              <DialogClose
                disabled={busy}
                render={<XButton className="-my-0.5" aria-label={t({ id: 'lightbox.close', defaultMessage: 'Close' })} />}
              />
            )}
            <DialogTitle className="min-w-0 flex-1 truncate py-1 text-lg font-bold md:text-base md:font-semibold">
              {part === 'links' ? linksTitle : part === 'hashtags' ? hashtagsTitle : t({ id: 'account.edit_profile', defaultMessage: 'Edit profile' })}
            </DialogTitle>
            {!part && (
              <Button size="sm" onClick={() => void save()} disabled={busy} className="max-md:h-9 max-md:px-4">
                {t({ id: 'lists.save', defaultMessage: 'Save' })}
              </Button>
            )}
          </div>
          {error && <p role="alert" className="text-destructive shrink-0 px-4 pt-3 text-sm">{error}</p>}

          <div
            ref={scroller}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain max-md:pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            {part ? (
              <div className="p-4">{part === 'links' ? links : hashtags}</div>
            ) : (
              <>
                <div className="bg-muted relative">
                  {shownHeader && shownHeader !== failedHeader ? (
                    <img src={shownHeader} alt="" onError={() => setFailedHeader(shownHeader)} className="aspect-[3/1] w-full object-cover" />
                  ) : (
                    <div className="aspect-[3/1] w-full" />
                  )}
                  <PictureButton
                    className="absolute right-3 bottom-3"
                    label={t({ id: 'eunha.profile.change_header_image', defaultMessage: 'Change header image' })}
                    upload={t({ id: 'eunha.profile.upload_header_image', defaultMessage: 'Upload header image' })}
                    remove={t({ id: 'eunha.profile.remove_header_image', defaultMessage: 'Remove header image' })}
                    disabled={busy}
                    onUpload={() => headerInputRef.current?.click()}
                    onRemove={shownHeader ? () => setHeaderChange('remove') : undefined}
                  />
                </div>

                <div className="relative -mt-10 ml-4 w-fit">
                  <Avatar className="ring-background md:ring-popover size-22 ring-4">
                    <AvatarImage src={shownAvatar} alt="" />
                    <AvatarFallback acct={account.acct} />
                  </Avatar>
                  <PictureButton
                    className="absolute -right-1.5 -bottom-1"
                    label={t({ id: 'eunha.profile.change_avatar_image', defaultMessage: 'Change avatar image' })}
                    upload={t({ id: 'eunha.profile.upload_avatar_image', defaultMessage: 'Upload avatar image' })}
                    remove={t({ id: 'eunha.profile.remove_avatar_image', defaultMessage: 'Remove avatar image' })}
                    disabled={busy}
                    onUpload={() => avatarInputRef.current?.click()}
                    onRemove={
                      avatarChange !== 'remove' && (avatarChange || hasCustomAvatar(account.avatar))
                        ? () => setAvatarChange('remove')
                        : undefined
                    }
                  />
                </div>

                <div className="mt-3 md:mt-0 md:space-y-4 md:p-4">
                  <label className={FIELD}>
                    <span className={FIELD_NAME}>
                      {t({ id: 'account_edit.display_name.title', defaultMessage: 'Display name' })}
                      <span className={FIELD_LEFT}>{DISPLAY_NAME_MAX - displayName.length}</span>
                    </span>
                    <Input
                      value={displayName}
                      maxLength={DISPLAY_NAME_MAX}
                      disabled={busy}
                      onChange={(event) => setDisplayName(event.currentTarget.value)}
                      placeholder={t({ id: 'eunha.profile.your_name', defaultMessage: 'Your name' })}
                      className={BARE}
                    />
                  </label>

                  <label className={FIELD}>
                    <span className={FIELD_NAME}>
                      {t({ id: 'onboarding.profile.note', defaultMessage: 'Bio' })}
                      <span className={FIELD_LEFT}>{NOTE_MAX - note.length}</span>
                    </span>
                    <Textarea
                      value={note}
                      maxLength={NOTE_MAX}
                      rows={5}
                      disabled={busy}
                      onChange={(event) => setNote(event.currentTarget.value)}
                      placeholder={t({ id: 'eunha.profile.tell_people_about_yourself', defaultMessage: 'Tell people about yourself' })}
                      className={cn(BARE, 'min-h-28 max-md:resize-none')}
                    />
                  </label>

                  {isPhone ? (
                    <>
                      <PartRow title={linksTitle} value={fields.length > 0 ? String(fields.length) : ''} disabled={busy} onOpen={() => openPart('links')} />
                      <PartRow
                        title={hashtagsTitle}
                        value={(featured ?? []).map((tag) => `#${tag.name}`).join(' ')}
                        disabled={busy}
                        onOpen={() => openPart('hashtags')}
                      />
                    </>
                  ) : (
                    <>
                      <section className="grid gap-2 text-sm">
                        <div className="text-muted-foreground flex items-center justify-between">
                          {linksTitle}
                          <span className="text-xs">{fields.length}/{FIELD_MAX}</span>
                        </div>
                        {links}
                      </section>
                      <section className="grid gap-2 border-t pt-4 text-sm">
                        <span className="text-muted-foreground">{hashtagsTitle}</span>
                        {hashtags}
                      </section>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        {cropDraft && (
          <ProfileImageCropModal
            draft={cropDraft}
            onCancel={closeCrop}
            onComplete={(file) => {
              const kind = cropDraft.kind
              closeCrop()
              stage(kind, file)
            }}
          />
        )}
        <ConfirmDialog
          question={discardChanges()}
          open={discarding}
          onAnswer={(discard) => {
            setDiscarding(false)
            if (discard) onCancel()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

// On a phone a field is a row across the screen, its name in the accent while
// it is written in; from `md` it is a box under its name.
const FIELD = 'group/field grid gap-1 text-sm max-md:border-b max-md:px-4 max-md:py-3 md:gap-2'
const FIELD_NAME =
  'text-muted-foreground max-md:group-focus-within/field:text-primary flex justify-between max-md:text-xs max-md:font-medium'
const FIELD_LEFT = 'text-muted-foreground text-xs font-normal tabular-nums max-md:invisible max-md:group-focus-within/field:visible'
const BARE =
  'max-md:h-auto max-md:rounded-none max-md:border-0 max-md:bg-transparent! max-md:p-0 max-md:focus-visible:ring-0'

/** What leads to a part of the editor with a phone's screen to itself. */
function PartRow({ title, value, disabled, onOpen }: { title: string; value: string; disabled: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onOpen}
      className="active:bg-muted focus-visible:bg-muted flex min-h-13 w-full items-center gap-2 border-b px-4 text-left text-base outline-none"
    >
      <span className="shrink-0">{title}</span>
      <span className="text-muted-foreground ml-auto min-w-0 truncate text-sm">{value}</span>
      <ChevronRight className="text-muted-foreground size-4 shrink-0" aria-hidden />
    </button>
  )
}

// The one button on a picture: with a picture of the member's own it offers
// another or none, and without one goes straight to choosing it.
function PictureButton({
  label,
  upload,
  remove,
  disabled,
  className,
  onUpload,
  onRemove,
}: {
  label: string
  upload: string
  remove: string
  disabled: boolean
  className: string
  onUpload: () => void
  onRemove?: () => void
}) {
  const look = cn(
    'size-9 rounded-full border-0 bg-neutral-800 text-white hover:bg-neutral-700 hover:text-white aria-expanded:bg-neutral-700 aria-expanded:text-white [&_svg]:size-4.5',
    className,
  )
  if (!onRemove) {
    return (
      <Button size="icon" variant="ghost" aria-label={upload} title={upload} disabled={disabled} onClick={onUpload} className={look}>
        <Camera />
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon" variant="ghost" aria-label={label} title={label} disabled={disabled} className={look} />}>
        <Camera />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
        <DropdownMenuItem onClick={onUpload}>
          <ImagePlus /> {upload}
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={onRemove}>
          <Trash2 /> {remove}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface CropDraft {
  kind: ImageKind
  file: File
  url: string
}

function cropConfig(kind: ImageKind) {
  return kind === 'avatar'
    ? { aspect: 1, width: 400, height: 400 }
    : { aspect: 3, width: 1500, height: 500 }
}

function ProfileImageCropModal({
  draft,
  onCancel,
  onComplete,
}: {
  draft: CropDraft
  onCancel: () => void
  onComplete: (file: File) => void
}) {
  const config = cropConfig(draft.kind)
  const frameRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 })
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [busy, setBusy] = useState(false)

  const clampPan = (next: { x: number; y: number }, nextZoom = zoom) => {
    const frame = frameRef.current
    if (!frame || imageSize.width === 0 || imageSize.height === 0) return next

    const frameWidth = frame.clientWidth
    const frameHeight = frame.clientHeight
    const scale = Math.max(
      frameWidth / imageSize.width,
      frameHeight / imageSize.height,
    ) * nextZoom
    const renderedWidth = imageSize.width * scale
    const renderedHeight = imageSize.height * scale
    const maxX = Math.max(0, (renderedWidth - frameWidth) / 2)
    const maxY = Math.max(0, (renderedHeight - frameHeight) / 2)

    return {
      x: Math.min(maxX, Math.max(-maxX, next.x)),
      y: Math.min(maxY, Math.max(-maxY, next.y)),
    }
  }

  useEffect(() => {
    setPan((current) => clampPan(current))
    // Re-clamp when the source image changes size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageSize.width, imageSize.height])

  const complete = async () => {
    const frame = frameRef.current
    const image = imageRef.current
    if (!frame || !image || imageSize.width === 0 || imageSize.height === 0) return

    setBusy(true)
    try {
      const frameWidth = frame.clientWidth
      const frameHeight = frame.clientHeight
      const scale = Math.max(
        frameWidth / imageSize.width,
        frameHeight / imageSize.height,
      ) * zoom
      const renderedWidth = imageSize.width * scale
      const renderedHeight = imageSize.height * scale
      const left = (frameWidth - renderedWidth) / 2 + pan.x
      const top = (frameHeight - renderedHeight) / 2 + pan.y
      const sourceX = Math.max(0, -left / scale)
      const sourceY = Math.max(0, -top / scale)
      const sourceWidth = Math.min(imageSize.width - sourceX, frameWidth / scale)
      const sourceHeight = Math.min(imageSize.height - sourceY, frameHeight / scale)

      const canvas = document.createElement('canvas')
      canvas.width = config.width
      canvas.height = config.height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error(t({ id: 'eunha.profile.could_not_prepare_image_crop', defaultMessage: 'Could not prepare image crop' }))
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(
        image,
        sourceX,
        sourceY,
        sourceWidth,
        sourceHeight,
        0,
        0,
        config.width,
        config.height,
      )
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (result) => {
            if (result) resolve(result)
            else reject(new Error(t({ id: 'eunha.profile.could_not_export_image_crop', defaultMessage: 'Could not export image crop' })))
          },
          draft.file.type || 'image/png',
          0.92,
        )
      })
      onComplete(new File([blob], draft.file.name, { type: blob.type }))
    } catch {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
    >
      <DialogContent className="gap-0 p-0 sm:max-w-xl">
        <div className="flex items-center border-b py-3.5 pr-14 pl-4">
          <DialogTitle className="font-semibold">
            {draft.kind === 'avatar' ? t({ id: 'eunha.profile.crop_avatar', defaultMessage: 'Crop avatar' }) : t({ id: 'eunha.profile.crop_header', defaultMessage: 'Crop header' })}
          </DialogTitle>
        </div>
        <div className="space-y-4 p-4">
          <div
            ref={frameRef}
            className="bg-muted relative w-full touch-none overflow-hidden border"
            style={{ aspectRatio: String(config.aspect) }}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              dragRef.current = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
              }
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current
              if (!drag || drag.pointerId !== event.pointerId) return
              const dx = event.clientX - drag.x
              const dy = event.clientY - drag.y
              dragRef.current = { ...drag, x: event.clientX, y: event.clientY }
              setPan((current) => clampPan({ x: current.x + dx, y: current.y + dy }))
            }}
            onPointerUp={(event) => {
              if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
            }}
            onPointerCancel={() => {
              dragRef.current = null
            }}
          >
            <img
              ref={imageRef}
              src={draft.url}
              alt=""
              draggable={false}
              className="absolute top-1/2 left-1/2 max-w-none select-none"
              style={{
                width: imageSize.width
                  ? `${imageSize.width * Math.max(
                      (frameRef.current?.clientWidth ?? 1) / imageSize.width,
                      (frameRef.current?.clientHeight ?? 1) / imageSize.height,
                    ) * zoom}px`
                  : undefined,
                transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px))`,
              }}
              onLoad={(event) => {
                setImageSize({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }}
            />
          </div>
          <label className="grid gap-2 text-sm">
            <span className="text-muted-foreground">{t({ id: 'account_edit.upload_modal.step_crop.zoom', defaultMessage: 'Zoom' })}</span>
            <input
              type="range"
              min="1"
              max="3"
              step="0.01"
              value={zoom}
              onChange={(event) => {
                const nextZoom = event.currentTarget.valueAsNumber
                setZoom(nextZoom)
                setPan((current) => clampPan(current, nextZoom))
              }}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onCancel} disabled={busy}>
              {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
            </Button>
            <Button onClick={() => void complete()} disabled={busy || imageSize.width === 0}>
              {t({ id: 'lists.save', defaultMessage: 'Save' })}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
