#!/usr/bin/env python3
"""Makes one very long chat (2,000 messages, about 5 MB) in a data folder.

The Chat page should open it in under half a second and scroll it without a
stutter, because only the messages around the viewport are laid out while the
rest keep the height they had. Usage, with the app closed:

  python tests/window/make_long_chat.py ../../data

then open the app with that data folder, open the chat called "Long chat",
and time the opening and the scrolling. The chat's id is printed.
"""

import json
import sys
import uuid

MESSAGES = 2000

USER = (
    "What happens when a reply is very long? "
    "Please explain it again with one more example than last time. "
    * 18
)
REASON = "Consider the length first, then the shape of the answer. " * 32
ASSISTANT = """\
## A long reply

A long reply is laid out only while it is on screen. The rest keeps its height.

- First the words are measured where they stand.
- Then the rows around them follow.
- The heights stay until the text changes.

```py
def height(text):
    return lines(text) * 22.4
```

| part | cost |
| ---- | ---- |
| words on screen | small |
| words elsewhere | none |
| heights kept | one number each |

> Only what is seen costs anything.

```js
function row(h) {
  return h > 0 ? h : estimate();
}
```
"""


def message(role, content, reasoning=""):
    return {
        "id": str(uuid.uuid4()),
        "role": role,
        "content": content,
        "reasoning": reasoning,
        "image": None,
        "timings": None,
        "finish": None,
        "stopped": False,
        "error": None,
        "createdAt": "2026-01-01T00:00:00.000Z",
    }


def main(folder):
    chat_id = str(uuid.uuid4())
    messages = []
    for i in range(MESSAGES // 2):
        messages.append(message("user", USER + " (#%d)" % i))
        messages.append(message("assistant", ASSISTANT + "\n(%d)\n" % i, REASON))
    chat = {
        "version": 1,
        "id": chat_id,
        "title": "Long chat",
        "modelId": "tiny-1",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-02T00:00:00.000Z",
        "settings": {"systemPrompt": "", "temperature": None, "maxTokens": None},
        "messages": messages,
    }
    text = json.dumps(chat, indent=2) + "\n"
    print("messages: %d, bytes: %d" % (len(messages), len(text.encode())))
    import os

    chats = os.path.join(folder, "local", "chats")
    os.makedirs(chats, exist_ok=True)
    with open(os.path.join(chats, chat_id + ".json"), "w", encoding="utf-8") as f:
        f.write(text)
    print("id: " + chat_id)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".try/long")
