export const guideCopy = {
  short: 'The short path',
  steps: [
    ['Check this PC', 'we read your graphics card, driver, memory and free space.'],
    ['Install the essentials', 'the GitHub Copilot app and the small tools it needs.'],
    ['AI engine', 'download the ready-made engine, or point at one you already have.'],
    ['Models', 'download one local model. One loads at a time. The first reply after switching takes about half a minute.'],
    ['Connect to Copilot', 'close GitHub Copilot, press one button, reopen it and pick your local model.'],
    ['Build with Copilot', 'Copilot does the setup. It can only use this app’s safe tools, and the app undoes changes when the standard is not met.'],
    ['Voice & Search (optional)', 'the laptop’s NPU runs speech and search beside the chat model. You download NVIDIA TensorRT yourself, run one setup, then start the services.'],
  ],
  questions: 'Questions',
  q: [
    ['Does anything leave my PC?', 'Chatting does not. Downloads come from GitHub, Hugging Face and winget sources.'],
    ['Why does the first reply take a while?', 'The local model has to load. Later replies run at the speed on its card.'],
    ['Can two local models run at once?', 'No. One chat model fits at a time, so picking another unloads the first.'],
    ['What does Voice & Search add?', 'Your laptop has a second AI chip, the NPU. It listens, speaks and searches while the main chip chats, so chatting does not slow down. Speech-to-text measured a 1.59% word error rate at 69× real time.'],
    ['Why do I download TensorRT myself?', 'NVIDIA’s licence says so. The Voice & Search page opens NVIDIA’s page and you pick the file you downloaded. The app never fetches it for you.'],
  ],
  wrong: 'If something goes wrong',
  fixes: [
    ['GitHub Copilot says it cannot connect.', 'Start the router on the Home page, then try again.'],
    ['The engine will not start and Windows mentions Smart App Control.', 'Windows Security › App & browser control › Smart App Control › Off lets the unsigned engine run.'],
    ['A download gets slow.', 'Pause it and resume. Downloads continue from where they stopped, even after restarting this app.'],
    ['GitHub Copilot got slow.', 'The usual cause is the prompt cache not being reused. The measured check is in the project docs.'],
  ],
};
