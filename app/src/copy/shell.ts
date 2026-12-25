export const shellCopy = {
  preview: 'Preview mode. System actions are turned off here.',
  guide: 'Easy guide',
  logs: 'Logs',
  logsEmpty: 'Nothing yet. Actions you start will write here.',
  minimise: 'Minimise',
  maximise: 'Maximise',
  close: 'Close',
  groups: {
    setup: 'Setup',
    workspace: 'Workspace',
    build: 'Build',
    system: 'System',
  },
  search: 'Search or jump to',
  /** The sidebar button's visible text: the full phrase (above) is its label and tooltip. */
  searchShort: 'Search',
  collapse: 'Collapse sidebar',
  expand: 'Expand sidebar',
  setupProgress: (done: number, total: number) => `${done} of ${total} done`,
  setupComplete: 'Setup complete',
  setupFinish: 'Finish setup',
  router: 'Model router',
  routerChecking: 'Checking…',
  routerStopped: 'Stopped',
  routerIdle: 'Running · no model loaded',
  routerLoaded: (name: string) => `Running · ${name}`,
  routerPreview: 'Unknown in preview',
  updateTitle: 'Update ready',
  updateDownloaded: (version: string | null) => `${version ? `Version ${version}` : 'A new version'} is downloaded. Restart now to update, or it installs when you close the app.`,
  unsigned: ' This update is unsigned.',
  restart: 'Restart now',
  restarting: 'Restarting…',
  later: 'Later',
  setup: 'Setup progress',
  /** Title-bar words for what is running, by run() label. A label not listed shows as "Working…". */
  busy: {
    all: 'Installing the essentials…',
    engine: 'Installing the AI engine…',
    pick: 'Choosing the engine folder…',
    build: 'Building the AI engine…',
    copilot: 'Connecting your models to Copilot…',
    close: 'Closing GitHub Copilot…',
    open: 'Opening…',
    start: 'Starting the model router…',
    stop: 'Stopping the model router…',
    startup: 'Changing start at sign-in…',
    'router-start': 'Starting the model router…',
    'services-start': 'Starting voice and search…',
    'services-stop': 'Stopping voice and search…',
    'npu-setup': 'Setting up the NPU…',
  } as Record<string, string>,
  busyOther: 'Working…',
  busyInstalling: 'Installing…',
};

/** Words for the title bar while run(label) is busy. Essentials uses winget package ids as labels. */
export function busyLabel(label: string): string {
  if (shellCopy.busy[label]) return shellCopy.busy[label];
  return /^[A-Za-z0-9]+\.[A-Za-z0-9.]+$/.test(label) ? shellCopy.busyInstalling : shellCopy.busyOther;
}
