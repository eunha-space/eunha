import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'

const xButtonVariants = cva(
  // The ground is all of the button, where a `Button` leaves its border out.
  // On a touch screen more than the ground takes a tap: `--reach` around it.
  'relative rounded-full border-0 bg-clip-border pointer-coarse:after:absolute pointer-coarse:after:-inset-(--reach)',
  {
    variants: {
      on: {
        page: 'bg-(--x-ground) text-foreground hover:bg-(--x-ground-hover) active:bg-(--x-ground-pressed)',
        picture: 'bg-black/60 text-white hover:bg-black/75 active:bg-black/85',
      },
      size: {
        // In the corner or the bar of a window, which on a phone fills the
        // screen.
        window: "size-9 [--reach:--spacing(1)] md:size-8 md:[--reach:--spacing(1.5)] [&_svg:not([class*='size-'])]:size-5 md:[&_svg:not([class*='size-'])]:size-4.5",
        // In a row, beside other buttons: as tall as a small one is drawn, whose
        // border is clear, and with its corners.
        row: 'size-6.5 rounded-[min(var(--radius-md),12px)] [--reach:--spacing(2.25)]',
        // In the corner of a picture, and of a small one.
        picture: 'size-7 [--reach:--spacing(2)]',
        thumbnail: "size-6 [--reach:--spacing(1)] [&_svg:not([class*='size-'])]:size-3.5",
        // At the end of a line of small text, which it makes no taller.
        line: "-my-1 size-6 [--reach:--spacing(1)] pointer-coarse:after:-inset-x-2 [&_svg:not([class*='size-'])]:size-3.5",
        // In a pill, whose name's end it reaches over, and no text after it.
        pill: "size-4.5 [--reach:--spacing(1.75)] pointer-coarse:after:-right-0.5 pointer-coarse:after:-left-3 [&_svg]:stroke-[2.5] [&_svg:not([class*='size-'])]:size-3",
        // In a field, whose height it reaches over.
        field: "size-5 [--reach:--spacing(1.5)] pointer-coarse:after:-left-3 [&_svg]:stroke-[2.5] [&_svg:not([class*='size-'])]:size-3",
      },
    },
    defaultVariants: { on: 'page', size: 'window' },
  },
)

/**
 * Every X in the web client: what closes a window, takes something off or
 * empties a field. It has a ground, so that it is seen to be a button before
 * anything is over it: a circle, or in a row the shape of the buttons there. `on` is what it lies on. Beside another button, a class such as
 * `pointer-coarse:after:-left-0.5` keeps its reach off that one.
 */
export function XButton({
  on,
  size,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'variant' | 'size' | 'className'> &
  VariantProps<typeof xButtonVariants> & { className?: string }) {
  return (
    <Button type="button" variant={null} size={null} className={cn(xButtonVariants({ on, size }), className)} {...props}>
      {children ?? <X aria-hidden />}
    </Button>
  )
}
