import { toast } from 'sonner'

function notify(text: string, intent: 'success' | 'error' = 'success') {
  if (intent === 'error') {
    toast.error(text, { duration: 7000 })
  } else {
    toast.success(text, { duration: 4500 })
  }
}

export function useNotifications() {
  return { notify }
}
