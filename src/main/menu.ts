import { app, BrowserWindow, Menu, shell } from 'electron'

/** Öffnet das Manual-Modal im Renderer des vordersten Fensters. */
export function notifyOpenManual(): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  win?.webContents.send('ui:openManual')
}

function notifyTogglePane(pane: 'sidebar' | 'chat' | 'desk'): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  win?.webContents.send('ui:togglePane', pane)
}

export function buildAppMenu(): Menu {
  const isMac = process.platform === 'darwin'
  const openManual: Electron.MenuItemConstructorOptions = {
    label: 'Manual',
    accelerator: 'CmdOrCtrl+/',
    click: () => notifyOpenManual(),
  }

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              openManual,
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'Darstellung',
      submenu: [
        {
          label: 'Seitenleiste ein-/ausblenden',
          accelerator: 'CmdOrCtrl+Alt+B',
          click: () => notifyTogglePane('sidebar'),
        },
        {
          label: 'Chat ein-/ausblenden',
          accelerator: 'CmdOrCtrl+J',
          click: () => notifyTogglePane('chat'),
        },
        {
          label: 'Desk ein-/ausblenden',
          accelerator: 'CmdOrCtrl+Alt+D',
          click: () => notifyTogglePane('desk'),
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      label: 'Manual',
      submenu: [isMac ? { label: 'Manual öffnen', click: () => notifyOpenManual() } : openManual],
    },
    {
      role: 'help',
      submenu: [
        { label: 'Manual', click: () => notifyOpenManual() },
        { type: 'separator' },
        {
          label: 'Easy Writing (GitHub)',
          click: () => void shell.openExternal('https://github.com/renejes/easy-writing'),
        },
      ],
    },
  ]

  return Menu.buildFromTemplate(template)
}
