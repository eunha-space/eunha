import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { useBackDismiss, type OverlayKind } from "@/hooks/use-back-dismiss"
import { useKeepsPlace } from "@/hooks/use-keeps-place"
import { Button } from "@/components/ui/button"
import { SheetClose, SheetGrip } from "@/components/ui/sheet-grip"
import { XButton } from "@/components/ui/x-button"
import { t } from "@/i18n.tsx"

/** `back`: what Back does in place of closing it, giving false where it stays
    open, as to ask first; `false` where Back is seen to elsewhere, or is not to
    close it. `kind`: `form` for one that fills a phone's screen, as its content
    then does too (`fillsPhone`). */
function Dialog({ back, kind = "window", ...props }: DialogPrimitive.Root.Props & {
  back?: false | (() => void | false)
  kind?: OverlayKind
}) {
  const actions = React.useRef<DialogPrimitive.Root.Actions>(null)
  useBackDismiss(back !== false && !!props.open, back || (() => actions.current?.close()), kind)
  useKeepsPlace(!!props.open)
  return (
    <SheetClose value={() => actions.current?.close()}>
      <DialogPrimitive.Root data-slot="dialog" actionsRef={actions} {...props} />
    </SheetClose>
  )
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        // Past the foot of the screen, which a keyboard going away uncovers (`covers-page`).
        "fixed inset-x-0 top-0 -bottom-120 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  fillsPhone = false,
  sheet = !fillsPhone,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** On a phone it is a page of its own, coming up from the foot. */
  fillsPhone?: boolean
  /** On a phone it is a sheet up from the foot of the screen, unless it is
      not one of the page's windows: a viewer, or what is typed into. */
  sheet?: boolean
}) {
  return (
    <DialogPortal>
      <DialogOverlay className={cn(sheet && "phone-sheet-dims")} />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          // So that no title runs under the X.
          showCloseButton && "[&_[data-slot=dialog-header]]:pr-7",
          sheet && "phone-sheet phone-sheet-window",
          fillsPhone &&
            "max-md:covers-page max-md:transition-none max-md:inset-0 max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:bg-background max-md:ring-0 max-md:data-open:zoom-in-100 max-md:data-open:slide-in-from-bottom-4 max-md:data-closed:zoom-out-100 max-md:data-closed:slide-out-to-bottom-2",
          className
        )}
        {...props}
      >
        {sheet && <SheetGrip />}
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={<XButton className="absolute top-1.5 right-1.5 md:top-2 md:right-2" />}
            aria-label={t({ id: "lightbox.close", defaultMessage: "Close" })}
          />
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "wrap-anywhere text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "wrap-anywhere text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
