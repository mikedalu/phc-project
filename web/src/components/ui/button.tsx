import type { ButtonHTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';

/**
 * Button. Matches docs/03-UI-PATTERNS.md §3.1.
 *
 * `transition-colors duration-100` and nothing slower: a 200 ms hover on a
 * button a cashier presses fifty times an hour reads as lag, not polish.
 */
const button = cva(
  'inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-md ' +
    'font-medium transition-all duration-100 ease-standard ' +
    'active:translate-y-px disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-55',
  {
    variants: {
      variant: {
        primary:
          'bg-primary text-text-inverse shadow-xs shadow-primary-900/15 ' +
          'hover:bg-primary-hover hover:shadow-sm active:bg-primary-active',
        secondary:
          'border border-border-strong bg-surface text-text shadow-xs ' +
          'hover:border-grey-500 hover:bg-grey-50 active:bg-grey-100',
        ghost: 'text-text-subtle hover:bg-surface-sunken hover:text-text active:bg-grey-200/60',
        danger: 'bg-danger text-text-inverse shadow-xs hover:bg-danger-fg active:translate-y-px',
      },
      size: {
        sm: 'h-8 px-3 text-sm',
        md: 'h-9 px-4 text-base',
        lg: 'h-11 px-5 text-md',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof button> {}

export function Button({ className, variant, size, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={cn(button({ variant, size }), className)} {...props} />;
}
