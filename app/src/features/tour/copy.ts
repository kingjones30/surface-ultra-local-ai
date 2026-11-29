import { libraryCopy } from '../library/copy';
import { copilotCenterCopy } from '../copilot-center/copy';

export const tourCopy = {
  title: 'A quick look around',
  skip: 'Skip',
  back: 'Back',
  next: 'Next',
  done: 'Done',
  step: (n: number, total: number) => `Step ${n} of ${total}`,
  replay: 'Show the welcome tour again',
  replayNote: 'Walk through the main areas one more time.',
  steps: [
    { target: 'Home', title: 'Home', body: 'Chat lives here. Start the router, then talk to a model on this PC.' },
    { target: 'Models', title: 'Models', body: 'Download a recipe. Files that recipes share are kept once.' },
    { target: libraryCopy.title, title: libraryCopy.title, body: 'See every model file, how much space it uses, and whether it checks out. You can also import a model of your own.' },
    { target: copilotCenterCopy.title, title: copilotCenterCopy.title, body: 'See which models GitHub Copilot can use, and add the tools it recommends.' },
    { target: 'Settings', title: 'Settings', body: 'Press Ctrl+K any time to search pages and actions. You can replay this tour from Settings.' },
  ],
};
