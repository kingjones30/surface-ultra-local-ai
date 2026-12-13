# Using your local models in Hermes Agent

Hermes Agent is an AI agent app from Nous Research, much like the GitHub Copilot app: you chat with it and it works with tools on your PC. It can talk to any OpenAI-compatible endpoint, so it can use the same local router that GitHub Copilot uses. **Publish to Hermes** sets that up: every model Super Ultra serves appears in Hermes' model picker under **Super Ultra**, with the context each one runs at on this PC. No account, no key, and nothing leaves the PC.

## In the app

Open **Build › Hermes Agent**. The page shows where Hermes stands (installed, how many Super Ultra models it lists, which model it starts with, whether the model router is running) and offers:

- **Publish to Hermes**: lists every downloaded model that this PC can run in Hermes. Run it again whenever you like; it replaces the list.
- **Hermes' default model**: the model Hermes starts with. *Keep Hermes' current choice* leaves Hermes' own setting alone. Super Ultra never replaces a default that points at another provider unless you pick a model here.
- **Keep Hermes up to date when I download or delete a model**: when on, the app publishes again by itself after the downloaded models change.
- **Open Hermes Agent** and **Remove from Hermes**.

The setup wizard asks the same question. Its **Use a local model instead of Copilot** path is for people who would rather not sign in to anything: one button installs the AI engine if needed, downloads the builder model that scored best in our builder test among those that fit the PC, sets Build to use it in Copilot's place, and, if you answer **Yes, list them in Hermes**, publishes your models to Hermes. If Hermes already has a model it starts with, it keeps it; a Hermes with no model yet starts on the builder model.

## From PowerShell

```powershell
.\scripts\Add-Hermes-Provider.ps1
```

```powershell
.\scripts\Add-Hermes-Provider.ps1 -Default gemma-4-12b-fast
```

```powershell
.\scripts\Add-Hermes-Provider.ps1 -Remove
```

The first lists the models; the second also makes one of them Hermes' default; the third takes them out again. Then, in Hermes, pick **Super Ultra** in the model picker, or type `/model <model> --provider super-ultra`.

## What gets written

The script asks Hermes to make the change itself (`hermes config set`), so Hermes checks the value and the rest of its settings, comments included, stay as they are. Super Ultra never edits Hermes' files. The result in Hermes' `config.yaml` looks like this:

```yaml
providers:
  super-ultra:
    name: Super Ultra
    base_url: http://127.0.0.1:9930/v1
    api_mode: chat_completions
    default_model: gemma-4-e4b-fast
    models:
      gemma-4-e4b-fast:
        context_length: 131072
      kat-coder-v2.5-dev-fast:
        context_length: 262144
```

- `base_url` is this PC's router, on the port in Super Ultra's settings. If you change the port, the Hermes page says the provider "points at another router port"; publish again to fix it.
- There is no API key. The router is on this PC and only answers on 127.0.0.1.
- `model.provider: custom:super-ultra` and `model.default` are written only when you choose a default model. **Remove from Hermes** clears them too, but only when they point at Super Ultra.

## Which models are listed

The same models the router serves, at the context it serves them with:

- the model files are on this PC,
- the model is not iced on the Dashboard,
- it fits this PC's GPU memory (see [which-model-fits.md](which-model-fits.md)),
- and it runs with **at least a 64K context** on this PC. Hermes refuses to start a session on a model with less, so such a model is left out and the page says why.

## Keep the router running

Hermes reaches the models through the router, so the router must be running while you chat. The Hermes page has a **Start the router** button when it is stopped, and **Settings** can start it when you sign in. As in Copilot, the first reply after switching models waits while the router loads that model ([model-swapping.md](model-swapping.md)).

## Measured on the development PC

| Check | Result |
| --- | --- |
| Publish 31 downloaded models (`-Default gemma-4-e4b-fast`) | exit 0 in 20–24 s; Hermes lists all 31 and starts with gemma-4-e4b-fast |
| First Hermes turn ("Reply with just the word OK") | "OK." in 90.2 s, including the first load of the model |
| Second turn in the same session (`--continue`) | "YES." in 10.1 s |
| Prompt cache on the second turn | the router read 24 new prompt tokens; the 11,085-token prompt from turn 1 was reused from the cache |
| Wizard: engine, builder model, Build, Hermes | all four steps done in 23 s with the model already on the PC (261 MB engine download and check included) |

Hermes Agent 1.0.2 on Windows 11 on Arm64, engine `engine-12974-4`.

## If something is off

| What you see | What to do |
| --- | --- |
| Hermes Agent is not installed on this PC | Install Hermes Agent from Nous Research, then press **Refresh** on the Hermes page. |
| A model is missing from Hermes | The Hermes page lists what was left out and why: too big for this PC, or less than a 64K context here. |
| Hermes cannot connect to the model | Start the router (Hermes page or Home), then try again. |
| Points at another router port | The router port changed in Settings. Press **Publish to Hermes** again. |
| Publishing failed | Open the Logs drawer: it shows what Hermes said. |
