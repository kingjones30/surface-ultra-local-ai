export function Guide() {
  return (
    <div className="guide">
      <h4>The short path</h4><ol>
        <li><b>Check this PC</b> — we read your graphics card, driver, memory and free space.</li>
        <li><b>Install the essentials</b> — the GitHub Copilot app and the small tools it needs.</li>
        <li><b>AI engine</b> — download the ready-made engine, or point at one you already have.</li>
        <li><b>Models</b> — download one model. One loads at a time; the first reply after switching takes about half a minute.</li>
        <li><b>Connect to Copilot</b> — close Copilot, press one button, reopen it and pick your model.</li>
        <li><b>Build with Copilot</b> — Copilot does the setup. It can only use this app&apos;s safe tools, and the app undoes changes when the standard is not met.</li>
        <li><b>Voice &amp; Search (optional)</b> — the laptop&apos;s NPU runs speech and search beside the chat model. You download NVIDIA TensorRT yourself, run one setup, then start the services.</li></ol>
      <h4>Questions</h4>
      <p><b>Does anything leave my PC?</b> Chatting does not. Downloads come from GitHub, Hugging Face and winget sources.</p>
      <p><b>Why does the first reply take a while?</b> The model has to load. Later replies run at the speed on its card.</p>
      <p><b>Can two models run at once?</b> No — one chat model fits at a time, so picking another unloads the first.</p>
      <p><b>What does Voice &amp; Search add?</b> Your laptop has a second AI chip, the NPU. It listens, speaks and searches while the main chip chats, so chatting does not slow down. Speech-to-text measured a 1.59% word error rate at 69× real time.</p>
      <p><b>Why do I download TensorRT myself?</b> NVIDIA&apos;s licence says so. The Voice &amp; Search page opens NVIDIA&apos;s page and you pick the file you downloaded — the app never fetches it for you.</p>
      <h4>If something goes wrong</h4>
      <p><b>Copilot says it cannot connect.</b> Start the router on the Home page, then try again.</p>
      <p><b>The engine will not start and Windows mentions Smart App Control.</b> Windows Security › App &amp; browser control › Smart App Control › Off lets the unsigned engine run.</p>
      <p><b>A download gets slow.</b> Pause it and resume — downloads continue from where they stopped, even after restarting this app.</p>
      <p><b>Copilot got slow.</b> The usual cause is the prompt cache not being reused; the measured check is in the project docs.</p>
    </div>
  );
}
