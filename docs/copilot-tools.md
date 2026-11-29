# Recommended Copilot tools: MCP servers, skills and plugins

These are the MCP servers, skills and plugins installed in the GitHub Copilot app alongside the local-model providers. Start with context7 + microsoft-learn + markitdown: the biggest everyday gains, with no accounts needed. Local models handle tool calls (MiniCPM-V 4.7 and Inkling 2 Mini made correct tool calls in tests), so MCP tools work with the local router, not only with cloud models.

## MCP servers

Copilot reads MCP servers from its `mcp-config.json`. A full working example is saved at [docs/examples/mcp-config.example.json](examples/mcp-config.example.json); copy it to Copilot's config location and adjust the executable paths.

| Server | What it does | How to install |
|---|---|---|
| context7 | Pulls current documentation for programming libraries into the chat, so code uses today's APIs. | Remote server, no install. |
| microsoft-learn | Searches and reads Microsoft Learn docs (Windows, Azure, .NET, PowerShell). | Remote server, no install. |
| huggingface-hf-mcp-server | Searches models, datasets and papers on the Hugging Face Hub (sign-in on first use). | Remote server; signs in on first use. |
| io-github-microsoft-EnterpriseMCP | Microsoft's enterprise MCP endpoint (Microsoft 365 / Entra data for work accounts). | Remote server; needs a work account. |
| markitdown | Converts PDF, Word, PowerPoint, Excel and HTML files to Markdown so the model can read them. | `uv tool install markitdown-mcp` (puts `markitdown-mcp.exe` alongside your other local tools). |
| windows-mcp | Lets Copilot operate Windows apps (click, type, read the screen, run shell commands, work with files). | `uv tool install windows-mcp`. |
| playwright | Browser automation through Microsoft Edge (testing web pages, filling forms). | Needs Node.js, then `npx -y @playwright/mcp@latest --browser msedge`. |

Safety note for windows-mcp: it is powerful. Keep the Registry tool excluded (`serve --exclude-tools Registry`, as in the example config) and review what it does before letting it act.

If a server reports "program not found" (seen with Playwright and MarkItDown), the cause is usually a missing runtime: install Node.js and uv, and use full paths to the installed tool executables in `mcp-config.json`. If Playwright fails to open a browser, add `--browser msedge` (it defaults to Chrome, which may not be installed).

## Skills

Skills live as folders in Copilot's skills directory (listed by `copilot skill list`):

- `docx`, `pdf`, `pptx`, `xlsx`: create and edit Office files and PDFs.
- `skill-creator`: write and test new skills.
- `playwright-cli`, `playwright-component-testing`, `playwright-trace`: browser test helpers.

Their toolchain: a uv Python environment with document libraries (lxml, openpyxl, pypdf, pdfplumber, Pillow, pandas, reportlab, markitdown, python-docx, python-pptx and others, plus a `python3.exe` copy) first on the user PATH; Node packages (docx, pptxgenjs, react, sharp, the Playwright CLI and others) in one folder exposed through `NODE_PATH`; and native ARM64 tools (LibreOffice, Poppler, qpdf, pandoc, Tesseract) appended to PATH. An end-to-end check converted Word to PDF through the skill's LibreOffice helper, rendered and OCR'd the page, and recalculated an xlsx formula to `2`.

## Plugins

- `awesome-copilot`: `ai-team-orchestration`.
- `microsoft-foundry`: Microsoft Foundry dev tools.

## Example config

```json
{
  "mcpServers": {
    "context7":                   { "type": "http",  "url": "https://mcp.context7.com/mcp", "tools": ["*"] },
    "microsoft-learn":            { "type": "http",  "url": "https://learn.microsoft.com/api/mcp", "tools": ["*"] },
    "huggingface-hf-mcp-server":  { "type": "sse",   "url": "https://huggingface.co/mcp?login", "tools": ["*"] },
    "io-github-microsoft-EnterpriseMCP": { "type": "http", "url": "https://mcp.svc.cloud.microsoft/enterprise", "tools": ["*"] },
    "markitdown":                 { "type": "local", "command": "markitdown-mcp", "tools": ["*"] },
    "windows-mcp":                { "type": "local", "command": "windows-mcp", "args": ["serve", "--exclude-tools", "Registry"], "tools": ["*"] },
    "playwright":                 { "type": "local", "command": "npx", "args": ["-y", "@playwright/mcp@latest", "--browser", "msedge"], "tools": ["*"] }
  }
}
```

The same JSON is saved at [docs/examples/mcp-config.example.json](examples/mcp-config.example.json). Replace the `command` values for the local servers with the full paths to your installed executables if Copilot reports "program not found".
