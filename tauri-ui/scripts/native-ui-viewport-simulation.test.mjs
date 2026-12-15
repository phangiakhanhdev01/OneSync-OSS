// @vitest-environment node
import { expect, it, vi } from 'vitest'
import viewportSimulation from './native-ui-viewport-simulation.cjs'

const {
  setSimulatedWebViewViewport,
  assertSimulatedViewportWithoutNativeResize,
  assertNativeWindowWithinWorkArea,
} = viewportSimulation

it('sends renderer-only device metrics and reuses one CDP session per page', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const newCDPSession = vi.fn().mockResolvedValue({ send })
  const page = { context: () => ({ newCDPSession }) }

  await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
  await setSimulatedWebViewViewport(page, { width: 3840, height: 2160 })

  expect(newCDPSession).toHaveBeenCalledExactlyOnceWith(page)
  expect(send.mock.calls).toEqual(
    [
      [390, 844],
      [3840, 2160],
    ].map(([width, height]) => [
      'Emulation.setDeviceMetricsOverride',
      {
        width,
        height,
        screenWidth: width,
        screenHeight: height,
        deviceScaleFactor: 1,
        mobile: false,
        screenOrientation: { angle: 0, type: 'landscapePrimary' },
      },
    ]),
  )

  const restarted = { context: () => ({ newCDPSession }) }
  await setSimulatedWebViewViewport(restarted, { width: 390, height: 844 })
  expect(newCDPSession).toHaveBeenNthCalledWith(2, restarted)
})

it('rejects native window drift or renderer size mismatch', () => {
  const native = {
    position: { x: -1200, y: 0 },
    size: { width: 1180, height: 780 },
    workArea: { position: { x: -1920, y: 0 }, size: { width: 1920, height: 1040 } },
  }
  const current = {
    native: structuredClone(native),
    viewport: { width: 3840, height: 2160 },
  }

  expect(() =>
    assertSimulatedViewportWithoutNativeResize({ native }, current, 3840, 2160),
  ).not.toThrow()
  expect(() =>
    assertSimulatedViewportWithoutNativeResize(
      { native },
      { ...current, native: { ...native, position: { x: -1199, y: 0 } } },
      3840,
      2160,
    ),
  ).toThrow(/moved the native window/)
  expect(() => assertSimulatedViewportWithoutNativeResize({ native }, current, 390, 844)).toThrow(
    /renderer viewport was not simulated/,
  )
})

it('checks the physical work area even on a monitor with negative origin', () => {
  const native = {
    position: { x: -1180, y: 0 },
    size: { width: 1180, height: 780 },
    workArea: { position: { x: -1920, y: 0 }, size: { width: 1920, height: 1040 } },
  }
  expect(() => assertNativeWindowWithinWorkArea({ native })).not.toThrow()
  expect(() =>
    assertNativeWindowWithinWorkArea({ native: { ...native, position: { x: -1179, y: 0 } } }),
  ).toThrow(/must fit inside its monitor work area/)
})
