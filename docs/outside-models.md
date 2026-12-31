# Outside models

Super Ultra can send a question to a model outside this PC: OpenRouter, OpenAI, DeepSeek, MiniMax, GLM (Z.ai), Ollama, or
any server that understands the OpenAI format. You bring your own key. **It is off until you turn it on**, and then only
what your rules allow goes out.

> [!WARNING]
> **This leaves your PC and costs money.** A question that goes out takes its whole chat with it: every message, and every
> file Copilot put into it. The provider reads it and charges your key. What was sent cannot be taken back.

## Turn it on

1. Open the **Router** page and turn on **Outside models**.
2. Add a provider, paste its key and press **Save key**.
3. **Get its list**, and pick the models you allow. If the list has no price, type both prices in. A model without prices
   is not used, because no limit could hold.
4. Say what may leave (below), set the limits and press **Save**.
5. Use **Try a question** to see where a question would go. Nothing is sent to a provider for this.

In Copilot, pick **Auto** ([auto-model.md](auto-model.md)). Any other app can use `http://127.0.0.1:9932/v1` with the model
`super-ultra-auto`, or name an outside model itself: `openrouter/<model>`. A named model follows the same never list,
checks and limits.

## What may leave this PC

Everything is answered here unless your rules allow a question out.

| Rule | How it decides |
|---|---|
| **Your own description** | Write it the way you would say it: "Hard maths and long design questions about my open-source projects. Never anything about customers, money or health." A model on this PC compares each question with it and with what you wrote before in the same chat. What does not clearly fit stays, also when a rule below would allow it. So does a chat with more than 24,000 letters of yours, because it is too long to compare. Files that a tool read are not compared, so put names that matter on the never list too. |
| **Kinds of question** | Only the ones you tick: hard thinking, coding, long chats, everyday questions, images, by the same signs Auto uses. With none ticked, your description alone decides. |
| **When no model here can do it** | For example a chat that has become too long for every model on this PC. The whole chat then goes out. |

These stop a question even when the rules above allow it:

| Stop | What it does |
|---|---|
| **Never list** | Words, names or folders, one on each line. A chat that contains one of them anywhere stays: in messages, files, tool calls and tool results, and also inside a longer word such as `contoso_invoice`. Entries of up to three letters count only as a word of their own. Capitals and the two kinds of slashes do not matter. |
| **Files that cannot be read here** | A chat with an attached PDF, a recording or anything else that is neither text nor an image stays. |
| **Passwords and keys** (on) | The usual forms of keys, tokens, passwords, card numbers and social security numbers. |
| **Images** (off) | Images go out only when you allow it. |
| **A chat that began here** | It stays here, so an old private message does not leave with a later question. The one exception is a chat no model here can go on with, if you allowed that above. A chat that went out goes on with the same model while the rules allow it. |
| **Limits** | Dollars a day (1) and a month (10), questions a day (50), length of an answer. Before a question goes out, the most it could cost is counted. If that is too much, it is answered here. An answer you stop halfway stays counted at that highest cost, because nobody says what it really was. |

If the provider gives an error, does not answer or refuses the key, a model on this PC answers instead. **Latest answers** on
the Router page shows where each answer came from, why, what it cost, and how many tokens the provider reused from its cache.

**Know the limits of these checks.** The description is judged by a model on this PC, and it can be wrong. We asked 57
questions with four different descriptions (31 December 2026). 37 of them were also used to find the best wording, 20 were new:

| Model that judged | Right | Went out wrongly | Stayed wrongly | Time |
|---|---|---|---|---|
| Gemma 4 12B, asked once | 57 of 57 | 0 | 0 | 0.3 s |
| Gemma 4 E4B, asked twice, has to say yes both times | 51 of 57 | 5 | 1 | 0.4 s |

The five were everyday questions such as "What is the capital of France?". None was about a topic that its description forbids,
but that is no promise. **Only these two models judge**, Gemma 4 12B first. Size does not make a good judge: larger models
that we tried said yes far too often, or gave no clear answer. If neither of the two is loaded, Super Ultra loads one
when there is room beside your other models. If it cannot, your description counts as “no” and the question stays here.

The search for passwords cannot find every one. The never list is exact for text, but no check can read what is written in a
picture. Put on the never list what must not leave under any circumstances. If nothing may leave, keep outside models off.
The provider's own bill is the exact one: set a spending limit there too.

## Your key

- It is kept in **Windows Credential Manager**, for your Windows account on this PC. It is not in a settings file, a log or
  a command line, and the app never shows it again.
- It belongs to the address it was saved for. If the address in the settings changes, the key is not sent there.
- Only encrypted addresses (https) are used, with the certificate checked, and redirects are not followed. Plain http is
  for programs on this PC, and for your own network only if you allow it.
- Programs that run under your Windows account can read your Credential Manager, and can use the paid models through the
  local address, within your limits. That is how Windows works. The limits, and one at the provider, are the protection.

## What is sent

The messages, the tools and the settings of the answer (such as its length), and nothing else the app put into the
request: no user field and no ids. Tools a provider would run itself and charge for, such as its web search, are taken out. OpenRouter is told
your prices as the highest it may charge. There, **Ask providers not to keep or train on it** also sends its switch for that. At the other providers the
terms of your account decide, so read them before you send work there.

| Provider | Address | Notes |
|---|---|---|
| OpenRouter | `https://openrouter.ai/api/v1` | One key for many makers. Its list has prices. |
| OpenAI | `https://api.openai.com/v1` | Type the prices in. |
| DeepSeek | `https://api.deepseek.com` | Type the prices in. |
| MiniMax | `https://api.minimax.io/v1` | Type the prices in. |
| GLM (Z.ai) | `https://api.z.ai/api/paas/v4` | Has no list: type the model's name and prices. This is the normal API, not the Coding Plan, whose terms name the tools it is for. |
| Ollama on this PC | `http://127.0.0.1:11434/v1` | No key, no limits: it stays here. Models whose name ends in `cloud` run at Ollama and count as outside. If you copied one under a new name without that ending, do not add it here. |
| Ollama Cloud | `https://ollama.com/v1` | Type the prices in. |
| Another one | yours | It must answer `/chat/completions` in the OpenAI format. |

## Files

| File | What is in it |
|---|---|
| `config\outside.json` | Providers, models, prices and rules. No key. If it cannot be read, nothing leaves. |
| `config\outside-spent.json` | Dollars and questions of today and this month. If it cannot be read, nothing leaves until you delete it. |
| `logs\auto-model.jsonl` | Where each answer came from, why, tokens and cost. Never text of a chat. |

The code is `scripts\auto_outside.py`, with Python's standard library only. Its tests run against a stand-in provider on
this PC: `python -m unittest discover -s scripts/tests -p "test_auto_outside.py"`.
