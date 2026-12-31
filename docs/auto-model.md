# The Auto model

**Auto** is one extra name in GitHub Copilot's model list. Pick it, and Super Ultra decides for each chat which of your
downloaded models answers. It is off until you turn it on, the models you pick by name work as before, and everything
stays on this PC, unless you turn on [outside models](outside-models.md) and your rules let a question out.

It exists for one reason: a swap is expensive. Loading another model takes about half a minute
([measured times](model-swapping.md#measured-swap-times)) and the new model has to read the whole chat again. So Auto does
not look for the perfect model for every question. It uses the one that is loaded whenever that one is good enough. With
[several models kept ready](model-swapping.md#keep-several-models-ready) there is more to choose from without a swap.

## Turn it on

- **In the app:** **Copilot Center**, the switch on the **Auto** card. GitHub Copilot is closed for a moment and opened
  again. The card then shows the latest choices and why they were made.
- **With PowerShell** (close Copilot first):

  ```powershell
  .\scripts\Add-Copilot-Provider.ps1 -Recipe super-ultra-auto
  .\scripts\Add-Copilot-Provider.ps1 -Recipe super-ultra-auto -Remove
  ```

Then pick **Auto (Super Ultra picks the model)** in Copilot. Auto starts and stops with the model router, at sign-in too.
After downloading a model with a larger context, turn Auto off and on (or press **Repair all**), so Copilot learns the new
limit. Any other app can use it as well: `http://127.0.0.1:9932/v1`, model `super-ultra-auto`, no key.

## How it chooses

The rules are fixed, and the first one that decides wins:

1. **Able.** A model must read images when the chat has one, and its context must hold the chat with room for the reply.
   When none can, you get a clear error, never a reply that ignored the image.
2. **Same chat, same model,** as long as that model is loaded. If it was unloaded, it loads again when no good one is there.
3. **A loaded model that is good enough.** For a question every model is. For coding, reasoning, long texts and chats with
   tools (Copilot's agent mode) a small one is not: a model that needs less than 10 GB, or whose measured builder score is
   below 15 of 23.
4. **A chat under way does not swap for quality,** only when rule 1 demands it.
5. **Otherwise the best one loads:** the highest builder score in `recipes\catalog.json` (an edition counts with the score
   of its original), then models without a score by size. Reasoning prefers a recipe that thinks.

If that model fails to load, or the engine says the chat is too long for it, Auto tries one other model, once.

What kind of task it is comes from simple signs: an image, the length, code or file names in your last message, words
such as "trade-offs" or "step by step". The words are English, so in other languages a coding question without code can
count as a plain question. Chats with tools are not affected.

### Your own preference

To name the model that should load for a kind of task, add `prefer` to `config\auto-model.json`. The kinds are `general`,
`coding`, `reasoning`, `long` and `vision`. It counts when a model has to load, and between loaded models; a good loaded model still comes before a load.

```json
{ "enabled": true, "prefer": { "coding": "kat-coder-v2.5-dev-fast" } }
```

## See what it chose

- the Auto card in Copilot Center,
- `logs\auto-model.jsonl` (at most two files of 512 KB), or `GET http://127.0.0.1:9932/auto/decisions`,
- the reply itself: its `model` field and the `X-Super-Ultra-Model` header name the model that answered.

Each entry has the time, the kind of task, the model, the reason, whether it had to load, and how long the choice took. No
text of a chat is ever stored.

## Measured

On the test PC, 31 December 2026, two runs, engine b12974, with Gemma 4 E4B, Nemotron 3.5 Lightning and Qwen4 35B-A3B among the
downloaded models:

| Request | Loaded before | Answered by | First word |
|---|---|---|---|
| A question | Gemma 4 E4B | Gemma 4 E4B, no swap | 0.13 to 0.14 s |
| A task with a tool | Gemma 4 E4B | Qwen4 35B-A3B, loaded for it | 11.8 to 20.2 s |
| Turn 2 of that chat (899 of 930 prompt tokens from the cache) | Qwen4 35B-A3B | the same | 0.3 to 1.3 s |
| A coding question | Nemotron 3.5 Lightning | Nemotron 3.5 Lightning, no swap | 0.24 to 0.25 s |
| An image | Nemotron 3.5 Lightning (text only) | Qwen4 35B-A3B, loaded for it | 19.7 to 20.0 s |

Auto adds 20 to 30 ms to the first word (140 against 120 ms and 160 against 130 ms, medians of 12 pairs each).

## How it is built

`scripts\auto_model.py`, one file with Python's standard library only, listens on `127.0.0.1` in front of the router. It
reads the request, writes the chosen model's id into it and passes the reply through as it arrives. The router still
loads, unloads and runs the models; llama.cpp is not changed. When you press Stop in a chat, the model stops writing at once. Requests from web
pages are refused ([security.md](security.md)). The port is `AutoModelPort` in `config\settings.json`, 9932 by default.

What it does not do: judge replies, or use several models for one reply. It asks a model on this PC only one thing, and only
when you wrote a description of what may go to an outside model: whether a question fits that description.
