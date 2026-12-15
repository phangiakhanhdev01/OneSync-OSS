"""Probe real Windows 11 Snap input on an isolated Portable copy."""
import ctypes as C
import ctypes.wintypes as W
from datetime import datetime, timezone
import json, os, shutil, subprocess, sys, tempfile, time
from pathlib import Path


def wait(check, message, seconds=10):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(.15)
    raise RuntimeError(message)


def probe(exe, startup_only=False):
    assert sys.platform == 'win32' and sys.getwindowsversion().build >= 22000
    def ps(command):
        return subprocess.check_output(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command], text=True, creationflags=subprocess.CREATE_NO_WINDOW)

    assert not ps('''$ErrorActionPreference = "Stop"; Get-CimInstance Win32_Process -Filter "Name = 'OneSync.exe' OR Name LIKE 'OneSync-%-portable.exe'" | Select-Object -ExpandProperty ProcessId''').strip(), 'Close other OneSync instances.'
    u = C.windll.user32
    u.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    for name, args, result in (
        ('GetForegroundWindow', [], W.HWND), ('GetAncestor', [W.HWND,W.UINT],W.HWND),
        ('WindowFromPoint',[W.POINT],W.HWND), ('GetClientRect',[W.HWND,C.POINTER(W.RECT)],W.BOOL),
        ('ClientToScreen',[W.HWND,C.POINTER(W.POINT)],W.BOOL), ('GetDpiForWindow',[W.HWND],W.UINT),
        ('SetForegroundWindow',[W.HWND],W.BOOL), ('MoveWindow',[W.HWND,C.c_int,C.c_int,C.c_int,C.c_int,W.BOOL],W.BOOL),
        ('IsZoomed',[W.HWND],W.BOOL), ('GetWindowThreadProcessId',[W.HWND,C.POINTER(W.DWORD)],W.DWORD),
        ('SendMessageTimeoutW',[W.HWND,W.UINT,W.WPARAM,W.LPARAM,W.UINT,W.UINT,C.POINTER(C.c_size_t)],W.LPARAM),
        ('PostMessageW',[W.HWND,W.UINT,W.WPARAM,W.LPARAM],W.BOOL), ('IsWindowVisible',[W.HWND],W.BOOL),
        ('GetWindowTextW',[W.HWND,W.LPWSTR,C.c_int],C.c_int),
    ):
        f=getattr(u,name); f.argtypes=args; f.restype=result
    callback = C.WINFUNCTYPE(W.BOOL,W.HWND,W.LPARAM)
    u.EnumWindows.argtypes=(callback,W.LPARAM)
    saved=W.POINT(); u.GetCursorPos(C.byref(saved))
    root=Path(tempfile.mkdtemp(prefix='onesync-native-snap-')).resolve()
    assert root.parent == Path(tempfile.gettempdir()).resolve()
    out=Path(__file__).resolve().parents[2]/'dist/test-results/windows-snap-layout'/datetime.now(timezone.utc).strftime('%Y-%m-%dT%H-%M-%S-%fZ')
    out.mkdir(parents=True)
    theme = os.environ.get('ONESYNC_NATIVE_SNAP_THEME', 'dark')
    assert theme in ('light', 'dark')
    print(out,flush=True)
    proc=hwnd=None

    def locate():
        handles=[]
        @callback
        def visit(handle,_):
            pid=W.DWORD()
            u.GetWindowThreadProcessId(handle,C.byref(pid))
            title=C.create_unicode_buffer(80)
            u.GetWindowTextW(handle,title,len(title))
            if pid.value==proc.pid and title.value=='OneSync' and u.IsWindowVisible(handle):
                handles.append(handle)
            return True
        u.EnumWindows(visit,0)
        return next(iter(handles),None)

    def rect():
        r,p=W.RECT(),W.POINT()
        assert u.GetClientRect(hwnd,C.byref(r)) and u.ClientToScreen(hwnd,C.byref(p))
        return p.x,p.y,r.right,r.bottom

    def caption():
        x,y,width,_=rect()
        dpi=u.GetDpiForWindow(hwnd)/96
        button=40 if width/dpi<=760 else 44
        p=W.POINT(x+width-round(button*1.5*dpi),y+round(20*dpi))
        child=u.WindowFromPoint(p)
        if child and u.GetAncestor(child,2)==hwnd:
            hit=C.c_size_t()
            packed=(p.x&0xffff)|((p.y&0xffff)<<16)
            if u.SendMessageTimeoutW(child,0x84,0,packed,2,500,C.byref(hit)) and hit.value==9:
                return p
        return None

    def screenshot(name):
        x,y,width,height=rect()
        dest=str(out/name).replace("'","''")
        ps(f"Add-Type -AssemblyName System.Drawing;$b=[Drawing.Bitmap]::new({width},{height});"
           f"$g=[Drawing.Graphics]::FromImage($b);$g.CopyFromScreen({x},{y},0,0,$b.Size);"
           f"$b.Save('{dest}',[Drawing.Imaging.ImageFormat]::Png);$g.Dispose();$b.Dispose()")

    def tap(key):
        u.keybd_event(key,0,0,0);u.keybd_event(key,0,2,0)

    def focus():
        u.SetForegroundWindow(hwnd)
        if u.GetForegroundWindow() != hwnd:
            # Windows can reject a programmatic activation from a background process.
            # Click only after confirming that an inert titlebar point is our window.
            x, y, _, _ = rect()
            titlebar = W.POINT(x + 225, y + 16)
            hit_window = u.WindowFromPoint(titlebar)
            if hit_window and u.GetAncestor(hit_window, 2) == hwnd:
                u.SetCursorPos(titlebar.x, titlebar.y)
                u.mouse_event(2, 0, 0, 0, 0)
                u.mouse_event(4, 0, 0, 0, 0)
        wait(lambda:u.GetForegroundWindow()==hwnd,'Could not focus the isolated window; no shortcuts sent.',4)

    try:
        copy=root/'OneSync.exe'
        shutil.copyfile(exe, copy)
        (root / 'OneSyncPortable.flag').touch()
        data_root = root / 'OneSyncData'
        data_root.mkdir()
        (data_root / 'settings.json').write_text(
            json.dumps({'theme': theme, 'syncs': []}), encoding='utf-8'
        )
        env={k:v for k,v in os.environ.items() if not k.upper().startswith(('ONESYNC_','WEBVIEW2_'))}
        for key in ('APPDATA','LOCALAPPDATA','WEBVIEW2_USER_DATA_FOLDER'):
            directory=root/key; directory.mkdir(); env[key]=str(directory)
        proc=subprocess.Popen([copy],cwd=root,env=env,creationflags=subprocess.CREATE_NO_WINDOW)
        hwnd=wait(locate,'OneSync did not open.',30)
        work=W.RECT()
        assert u.SystemParametersInfoW(0x30,0,C.byref(work),0)
        if startup_only:
            # Measure before any MoveWindow, focus request, or simulated user input.
            x, y, width, height = rect()
            scale = u.GetDpiForWindow(hwnd) / 96
            offset = (x + width / 2 - (work.left + work.right) / 2,
                      y + height / 2 - (work.top + work.bottom) / 2)
            contained = (x >= work.left and y >= work.top and
                         x + width <= work.right and y + height <= work.bottom)
            passed = contained and max(abs(value) for value in offset) <= 12 * scale
            evidence = {
                'result': 'passed' if passed else 'failed',
                'startup': [x, y, width, height],
                'primaryWorkArea': [work.left, work.top, work.right, work.bottom],
                'centerOffset': offset,
                'insideWorkArea': contained,
            }
            (out / 'startup.json').write_text(json.dumps(evidence, indent=2) + '\n', encoding='utf-8')
            print(json.dumps(evidence))
            assert passed, 'OneSync did not open centered in the primary work area.'
            return
        assert work.right-work.left>=1024 and work.bottom-work.top>=740
        assert u.MoveWindow(hwnd,work.left+20,work.top+25,1000,660,True)
        focus()
        p=wait(caption,'Maximize caption did not return HTMAXBUTTON.',18)
        print(f'Native HTMAXBUTTON at {p.x}, {p.y}',flush=True)
        screenshot('before-hover.png')
        u.SetCursorPos(p.x,p.y); time.sleep(1.35)
        screenshot('snap-layout-hover.png')
        # Verify the target belongs to the Windows Shell before pressing a native tile.
        scale=u.GetDpiForWindow(hwnd)/96
        tile=W.POINT(p.x-round(135*scale),p.y+round(55*scale))
        tile_hwnd=u.WindowFromPoint(tile)
        owner=W.DWORD()
        assert tile_hwnd and u.GetAncestor(tile_hwnd,2)!=hwnd
        u.GetWindowThreadProcessId(tile_hwnd,C.byref(owner))
        host=ps(f'(Get-Process -Id {owner.value}).ProcessName').strip().lower()
        assert host in ('explorer','shellexperiencehost'), f'Tile is not in the Windows Shell: {host}'
        u.SetCursorPos(tile.x,tile.y)
        u.mouse_event(2,0,0,0,0);u.mouse_event(4,0,0,0,0)

        def snapped():
            x,y,width,height=rect()
            return (x,y,width,height) if abs(x-work.left)<=18 and width<(work.right-work.left)*.9 and height>=(work.bottom-work.top)*.85 else None

        zone=wait(snapped,'Windows did not put OneSync in the first Snap zone.',8)
        tap(0x1b); screenshot('snapped-window.png')
        focus()
        for expected in (True,False):
            p=wait(caption,'Native hitbox did not follow the resized window.',6)
            u.SetCursorPos(p.x,p.y)
            u.mouse_event(2,0,0,0,0);u.mouse_event(4,0,0,0,0)
            wait(lambda:bool(u.IsZoomed(hwnd))==expected,f'Native caption click failed: maximized={expected}',6)
        assert u.MoveWindow(hwnd, work.left + 20, work.top + 25, 640, 520, True)
        compact = wait(caption, 'The native hitbox did not move to the compact titlebar.', 6)
        u.SetCursorPos(compact.x, compact.y)
        time.sleep(1.35)
        screenshot('snap-layout-hover-compact.png')
        tap(0x1b)
        result = {
            'result': 'passed',
            'caption': 'HTMAXBUTTON',
            'theme': theme,
            'dpi': u.GetDpiForWindow(hwnd),
            'hoverMenuOwner': host,
            'snapped': zone,
            'nativeMaximizeRestore': True,
            'compactCaption': True,
        }
        (out/'result.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(result))
    finally:
        u.SetCursorPos(saved.x,saved.y)
        if proc and proc.poll() is None:
            if hwnd: u.PostMessageW(hwnd,0x10,0,0)
            try: proc.wait(3)
            except subprocess.TimeoutExpired: proc.terminate();proc.wait(5)
        for _ in range(12):
            try: shutil.rmtree(root); break
            except OSError: time.sleep(.3)
        if root.exists(): print('Temporary WebView still owns its isolated fixture.', file=sys.stderr)


if __name__=='__main__':
    assert len(sys.argv) == 2 or (len(sys.argv) == 3 and sys.argv[2] == '--startup-only'), (
        'Usage: python scripts/test-desktop-snap-layout.py <OneSync.exe> [--startup-only]'
    )
    probe(Path(sys.argv[1]).resolve(strict=True), startup_only=len(sys.argv) == 3)
