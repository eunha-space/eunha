import * as React from "react"
import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar"
import { UserRound } from "lucide-react"

import { forgetPicture, notePictureLoaded, pictureLoaded } from "@/lib/loaded-pictures"
import { avatarLetter, hasCustomAvatar } from "@/lib/profile-images"
import { cn } from "@/lib/utils"

// Round unless `className` says otherwise; what is in it takes its shape.
function Avatar({
  className,
  size = "default",
  ...props
}: AvatarPrimitive.Root.Props & {
  size?: "default" | "sm" | "lg"
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      className={cn(
        "group/avatar relative flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-border after:mix-blend-darken data-[size=lg]:size-10 data-[size=sm]:size-6 dark:after:mix-blend-lighten",
        className
      )}
      {...props}
    />
  )
}

// Base UI loads each picture anew wherever it is drawn, with the fallback in
// its place until then, so one that has loaded before is drawn without it:
// every avatar on a page flashed its fallback as the page opened. The server's
// default picture is not drawn: the fallback stands for it.
function AvatarImage({
  className,
  src,
  onFailed,
  ...props
}: React.ComponentProps<"img"> & {
  /** `src` did not load, and the fallback is there in its place. */
  onFailed?: () => void
}) {
  const [loadedBefore, setLoadedBefore] = React.useState(() => pictureLoaded(src))
  const classes = cn("aspect-square size-full rounded-[inherit] object-cover", className)
  if (!hasCustomAvatar(src)) return null
  if (loadedBefore) {
    return (
      <img
        data-slot="avatar-image"
        decoding="sync"
        className={classes}
        {...props}
        src={src}
        onError={() => {
          forgetPicture(src)
          setLoadedBefore(false)
        }}
      />
    )
  }
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={classes}
      {...props}
      src={src}
      onLoadingStatusChange={(status) => {
        if (status === "loaded") notePictureLoaded(src)
        if (status === "error") onFailed?.()
      }}
    />
  )
}

// The first letter of the handle, in the place of a picture that is not set or
// does not load. While one is on its way its place is plain, as a letter there
// would flash. The letter is drawn by CSS, a share of the picture's size, though
// never too small to read: it is not text to be read out, found or copied along
// with the name beside it. It is quieter than a name, as many are on a page.
function AvatarFallback({
  acct,
  className,
  ...props
}: Omit<AvatarPrimitive.Fallback.Props, "children"> & {
  /** Whose picture it is. An icon of a person stands for no one known. */
  acct: string | null | undefined
}) {
  const letter = avatarLetter(acct)
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={(state) => cn(
        "flex size-full items-center justify-center rounded-[inherit] bg-accent text-[color-mix(in_oklab,var(--muted-foreground)_90%,var(--accent))] [container-type:size] group-has-data-[slot=avatar-image]/avatar:hidden",
        state.imageLoadingStatus === "loading" && "*:invisible",
        className
      )}
      {...props}
    >
      {letter ? (
        <span
          aria-hidden
          data-letter={letter}
          className="text-[length:max(45cqh,9px)] leading-none font-normal before:content-[attr(data-letter)]"
        />
      ) : (
        <UserRound className="size-3/5 fill-current" />
      )}
    </AvatarPrimitive.Fallback>
  )
}

function AvatarBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground bg-blend-color ring-2 ring-background select-none",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        className
      )}
      {...props}
    />
  )
}

function AvatarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group"
      className={cn(
        "group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
        className
      )}
      {...props}
    />
  )
}

function AvatarGroupCount({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        "relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm text-muted-foreground ring-2 ring-background group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3",
        className
      )}
      {...props}
    />
  )
}

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
}
