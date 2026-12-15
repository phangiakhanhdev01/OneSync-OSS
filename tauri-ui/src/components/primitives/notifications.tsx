import type { CSSProperties } from 'react'
import { Toaster } from 'sonner'
import { CircleCheck, Info, Loader2, OctagonX, TriangleAlert } from 'lucide-react'

export function Notifications({ dark, label }: { dark: boolean; label: string }) {
  return (
    <Toaster
      theme={dark ? 'dark' : 'light'}
      containerAriaLabel={label}
      position="top-right"
      className="toaster group onesync-toast-viewport"
      visibleToasts={3}
      expand
      closeButton={false}
      gap={8}
      offset={12}
      mobileOffset={12}
      icons={{
        success: <CircleCheck className="size-4" />,
        info: <Info className="size-4" />,
        warning: <TriangleAlert className="size-4" />,
        error: <OctagonX className="size-4" />,
        loading: <Loader2 className="size-4 animate-spin" />,
      }}
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius-xl)',
          '--width': 'min(360px, calc(100vw - 24px))',
        } as CSSProperties
      }
      toastOptions={{ classNames: { toast: 'cn-toast onesync-toast' } }}
    />
  )
}
