// Build Mode. A script deploy checks the PC, downloads the recipe's files, starts the router, runs the gates and undoes
// its own changes when a step fails; a local builder model or GitHub Copilot can then repair the failures (Repairer).
// Copilot's program runs in a container and gets the same tools through its only way out (contain.h).
// One task per file below build/, with one header each. The rest of the core sees only this header.
#pragma once

#include "build/agent.h"
#include "build/agent_chat.h"
#include "build/agent_prompt.h"
#include "build/calls.h"
#include "build/copilot.h"
#include "build/events.h"
#include "build/gates_common.h"
#include "build/gates_fast.h"
#include "build/gates_model.h"
#include "build/gates_runner.h"
#include "build/guided.h"
#include "build/journal.h"
#include "build/mcp.h"
#include "build/preset.h"
#include "build/recipe_files.h"
#include "build/router_tools.h"
#include "build/run.h"
#include "build/script_tools.h"
#include "build/session.h"
#include "build/timeline.h"
