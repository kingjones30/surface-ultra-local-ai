import { app, Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import * as path from 'path';
import type { Host } from './host';
import { dashboardEngine, dashboardLoad, dashboardSetMode, dashboardSnapshot, dashboardUnload } from './features/dashboard/index';
import { buildTrayMenu, type TrayAction, type TrayItem } from './features/dashboard/logic';

let tray: Tray | null = null;
let quitting = false;
let refreshing: Promise<void> | null = null;

/** True once a real quit starts, so the window's close-to-tray does not stop it. */
export function trayQuitting(): boolean {
  return quitting;
}

export function markTrayQuitting(): void {
  quitting = true;
}

async function runAction(ctx: Host, item: TrayItem, showWindow: () => void): Promise<void> {
  const action: TrayAction | undefined = item.action;
  if (!action) return;
  try {
    switch (action.kind) {
      case 'open': showWindow(); break;
      case 'quit': markTrayQuitting(); app.quit(); break;
      case 'engine-start': await dashboardEngine(ctx, true); break;
      case 'engine-stop': await dashboardEngine(ctx, false); break;
      case 'load': await dashboardLoad(ctx, action.id); break;
      case 'unload': await dashboardUnload(ctx, action.id); break;
      case 'ice': await dashboardSetMode(ctx, action.id, 'iced'); break;
      case 'thaw': await dashboardSetMode(ctx, action.id, 'swap'); break;
      // Clicking the ticked Always-on or On-demand entry asks for the other mode's opposite:
      // Always-on off returns the model to on demand, and On-demand is its own target.
      case 'always': await dashboardSetMode(ctx, action.id, item.checked ? 'swap' : 'always'); break;
      case 'swap': await dashboardSetMode(ctx, action.id, 'swap'); break;
    }
  } catch { /* the next refresh shows the real state; the tray has no log panel */ }
  void refreshTrayMenu(ctx, showWindow);
}

function toMenuItems(ctx: Host, items: TrayItem[], showWindow: () => void): MenuItemConstructorOptions[] {
  return items.map((item) => {
    if (item.separator) return { type: 'separator' as const };
    if (item.children) {
      return { label: item.label, submenu: toMenuItems(ctx, item.children, showWindow) };
    }
    return {
      label: item.label,
      enabled: !item.disabled,
      ...(item.checked !== undefined ? { type: 'checkbox' as const, checked: item.checked } : {}),
      click: () => { void runAction(ctx, item, showWindow); },
    };
  });
}

export async function refreshTrayMenu(ctx: Host, showWindow: () => void): Promise<void> {
  if (!tray) return;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const snap = await dashboardSnapshot(ctx);
      const freeGpuGB = snap.gpu.freeMiB === null ? null : Math.round(((snap.gpu.freeMiB * 1048576) / 1e9) * 10) / 10;
      const items = buildTrayMenu({
        engineRunning: snap.engine.running,
        enginePort: snap.engine.port,
        freeGpuGB,
        models: snap.models.map((m) => ({ id: m.id, title: m.title, mode: m.mode, loaded: m.loaded })),
      });
      tray?.setContextMenu(Menu.buildFromTemplate(toMenuItems(ctx, items, showWindow)));
      tray?.setToolTip(snap.engine.running
        ? `${ctx.brand.productName}: engine running on port ${snap.engine.port}`
        : `${ctx.brand.productName}: engine stopped`);
    } catch { /* keep the last menu; the next refresh tries again */ }
  })();
  try { await refreshing; } finally { refreshing = null; }
}

/** Creates the taskbar tray icon. The menu refreshes every 10 s and again each time it opens. */
export function installTray(ctx: Host, showWindow: () => void): Tray | null {
  if (tray) return tray;
  const iconPath = path.join(__dirname, '..', 'build', 'icon.ico');
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) return null;
  tray = new Tray(image);
  tray.setToolTip(ctx.brand.productName);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  // A right-click opens the menu: rebuild it first so it never shows a stale state.
  tray.on('right-click', () => { void refreshTrayMenu(ctx, showWindow); });
  void refreshTrayMenu(ctx, showWindow);
  const timer = setInterval(() => { void refreshTrayMenu(ctx, showWindow); }, 10_000);
  timer.unref?.();
  app.once('before-quit', () => {
    clearInterval(timer);
    tray?.destroy();
    tray = null;
  });
  return tray;
}
