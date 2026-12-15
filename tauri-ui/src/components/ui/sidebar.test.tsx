import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  Sidebar,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from './sidebar'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.cookie = 'sidebar_state=; path=/; max-age=0'
})

function mockMatchMedia() {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
}

it('lets OneSync control persistence and preserve the browser shortcut', () => {
  mockMatchMedia()
  const change = vi.fn()
  const view = render(
    <SidebarProvider open onOpenChange={change} keyboardShortcut={false}>
      <Sidebar collapsible="none">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive aria-current="page">
              Overview
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <SidebarTrigger />
      </Sidebar>
    </SidebarProvider>,
  )
  const sidebar = view.container.querySelector('[data-slot="sidebar"]')
  expect(sidebar?.getAttribute('data-state')).toBe('expanded')
  expect(sidebar?.closest('[data-slot="sidebar-wrapper"]')?.hasAttribute('style')).toBe(false)
  expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('data-active')).toBe('true')
  fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Toggle Sidebar' }))
  expect(change).toHaveBeenCalledWith(false)
  expect(document.cookie).not.toContain('sidebar_state')
})
