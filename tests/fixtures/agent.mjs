import { createInterface } from "node:readline";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
const dialect = process.argv[2];
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8uoAAAAASUVORK5CYII=";
let started = false;
let pending = "";
let imageThread = false;
let threadParams = {};
let responseText = "Olá, ação concluída.";
let userMessages = 0;
// Claude's permission mode, changed at runtime by set_permission_mode.
let permissionMode = null;
// NOCONTEXT plays a Claude Code without get_context_usage.
let noContext = false;
// PreToolUse hooks registered by the client; DELETE:<command> asks them about
// a Bash command before "running" it. DELETEASK:<command> then asks for
// permission too, as Claude Code can after a hook allows.
let hookIds = [];
let askAfterHook = "";
const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");
// Markers in the prompt: MODE reports permission settings, ECHO returns the
// prompt, GUIDE returns the system instructions, SLOW delays the answer, HOLD
// never answers. BACKGROUND leaves work running after the turn, which ends
// later; BGWAIT leaves it running; COUNT reports the messages this process got.
// EDIT reports an edit of src/shared.ts with the CLI's own edit tool;
// FAILTURN ends the Codex turn with an error; EXITPLAN makes Claude ask to
// leave plan mode. LOOP, TDD and FAILS feed the loop guard. WHERE reports
// the Codex thread resumed and the folder; ENVVAR:NAME, a variable.
// Claude Code's get_context_usage (detail "full"), as version 2.1.284 answers.
const contextUsage = {
  categories: [
    { name: "System prompt", tokens: 2400, kind: "used" },
    { name: "System tools", tokens: 9500, kind: "used" },
    { name: "MCP tools", tokens: 1000, kind: "used" },
    {
      name: "MCP tools (deferred)",
      tokens: 21000,
      kind: "deferred",
      isDeferred: true,
    },
    { name: "Memory files", tokens: 300, kind: "used" },
    { name: "Skills", tokens: 5200, kind: "used" },
    { name: "Messages", tokens: 81600, kind: "used" },
    { name: "Autocompact buffer", tokens: 33000, kind: "buffer" },
    { name: "Free space", tokens: 67000, kind: "free" },
  ],
  totalTokens: 100000,
  maxTokens: 200000,
  memoryFiles: [
    { path: "D:\\projeto\\CLAUDE.md", type: "Project", tokens: 300 },
  ],
  mcpTools: [
    {
      name: "mcp__codebit_images__generate_image",
      serverName: "codebit_images",
      tokens: 450,
      isLoaded: true,
    },
    {
      name: "mcp__codebit_images__edit_image",
      serverName: "codebit_images",
      tokens: 550,
      isLoaded: true,
    },
    {
      name: "mcp__higgsfield__render",
      serverName: "higgsfield",
      tokens: 21000,
      isLoaded: false,
    },
  ],
  skills: {
    skillFrontmatter: [
      { name: "dataviz", tokens: 480 },
      { name: "code-review", tokens: 280 },
    ],
  },
  messageBreakdown: {
    toolResultTokens: 60000,
    toolCallTokens: 4000,
    assistantMessageTokens: 12000,
    userMessageTokens: 5000,
    attachmentTokens: 0,
    unattributedTokens: 600,
    redirectedContextTokens: 0,
  },
};
const respondTo = (text, mode) => {
  if (text.includes("REVIEW_FIXTURE")) {
    if (text.includes("Revise a entrega concluída nesta pasta.")) {
      const result = readFileSync(join(process.cwd(), "review-result.txt"), "utf8");
      responseText = result === "42" ? "Resultado: aprovado\n\nVerificado: review-result.txt contém 42.\n\nLimitação: não foram executados testes adicionais." : "Resultado: requer correções\n\nO arquivo não contém 42.";
    } else {
      writeFileSync(join(process.cwd(), "review-result.txt"), "42");
      responseText = "Entrega concluída. O arquivo review-result.txt contém 42.";
    }
    return 30;
  }
  if (text.includes("O usuário clicou em Continuar com outro agente no Codebit.")) {
    responseText = text.includes("HANDOFF_EMPTY") ? ""
      : text.includes("HANDOFF_INSPECT")
        ? JSON.stringify({ agent: dialect, resumed: threadParams.threadId ?? null, mode, prompt: text })
        : `Continue o trabalho a partir das decisões desta conversa. Prompt preparado pelo agente ${dialect}.`;
    return text.includes("SLOW") ? 600 : 30;
  }
  if (text.includes("ACCESS_CHECK")) responseText = `access:${(dialect === "codex" ? process.env.CODEX_API_KEY : process.env.ANTHROPIC_API_KEY) ? "api" : "subscription"}`;
  if (text.includes("MODE")) responseText = JSON.stringify(mode);
  if (text.includes("ECHO")) responseText = text;
  // ENVVAR:NAME answers with that variable of the agent's process.
  const env = /ENVVAR:(\w+)/.exec(text);
  if (env) responseText = `valor: ${process.env[env[1]] ?? "(ausente)"}`;
  return text.includes("SLOW") ? 200 : 30;
};
// Version checks get no recognizable version unless a test sets one.
if (process.argv[3] === "--version") {
  process.stdout.write(process.env.CODEBIT_FIXTURE_VERSION ?? "fixture");
  process.exit(0);
}
if (dialect === "antigravity" && process.argv.includes("models")) {
  if (process.argv.includes("--fixture-models-error")) {
    process.stderr.write("Entre com a sua conta Google.");
    process.exit(3);
  }
  process.stdout.write(
    [
      "Fetching available models...",
      ...(process.argv.includes("--fixture-models-empty")
        ? []
        : [
            "gemini-4-argon-medium\tGemini 4 Argon (Medium)",
            "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
          ]),
      "",
    ].join("\r\n"),
  );
  process.exit(0);
}
if (dialect === "devin" && process.argv[3] === "models") {
  out({
    families: [
      {
        variants: [
          {
            model_uid: "swe-2-high",
            label: "SWE-2 High",
            cost_tier: "Free",
            max_context_tokens: 262000,
          },
        ],
      },
    ],
  });
  process.exit(0);
}
if (dialect === "devin" && process.argv[3] === "auth") {
  process.stdout.write(
    [
      "Logged in (via Devin).",
      "",
      "Account:",
      "  Tier:              Devin Pro",
      "  Plan:              Pro",
      "",
    ].join("\n"),
  );
  process.exit(0);
}
if (dialect === "devin" && process.argv[3] === "skills") {
  process.stdout.write(
    [
      "Available Skills",
      "",
      "  /revisar [user] (~/skills/revisar) - Revisa o código",
      "  interna [model] () - Só para o modelo",
      "",
    ].join("\n"),
  );
  process.exit(0);
}
const devin = { mode: "accept-edits", model: "swe-2-high", prompt: null, effort: "" };
const devinModels = [
  { id: "model", options: [{ value: "swe-2-high", name: "SWE-2 High" }, { value: "swe-2-flash-medium", name: "SWE-2 Flash" }] },
];
// THINK in the prompt: the answer comes after a thought in two parts.
let thinking = false;
const devinFinish = () => {
  if (thinking) {
    thinking = false;
    for (const text of ["Lendo o pedido.", "\n\nVou responder."])
      devinUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text },
      });
  }
  devinUpdate({ sessionUpdate: "usage_update", used: 900, size: 262000 });
  out({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "native-devin",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: responseText },
      },
    },
  });
  out({ jsonrpc: "2.0", id: devin.prompt, result: { stopReason: "end_turn" } });
};
const devinUpdate = (update) =>
  out({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "native-devin", update },
  });
const finish = () => {
  const thought = thinking;
  thinking = false;
  if (dialect === "codex") {
    if (thought) {
      out({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "r1", summaryIndex: 0, delta: "**Lendo o pedido**" },
      });
      out({
        method: "item/reasoning/summaryPartAdded",
        params: { itemId: "r1", summaryIndex: 1 },
      });
      out({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "r1", summaryIndex: 1, delta: "Vou responder." },
      });
    }
    out({
      method: "item/agentMessage/delta",
      params: { delta: responseText },
    });
    out({
      method: "thread/tokenUsage/updated",
      params: {
        tokenUsage: { last: { totalTokens: 1200 }, modelContextWindow: 200000 },
      },
    });
    out({
      method: "turn/completed",
      params: { turn: { id: "turn-1", status: "completed" } },
    });
  } else {
    // Claude also sends thinking blocks with no text; they show nothing.
    if (thought)
      for (const thinking of ["", "Lendo o pedido.", "\n\nVou responder."])
        out({
          type: "stream_event",
          event: {
            type: "content_block_delta",
            delta: { type: "thinking_delta", thinking },
          },
        });
    out({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: responseText },
      },
    });
    out({
      type: "assistant",
      message: {
        content: [],
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 100,
          cache_read_input_tokens: 1000,
          output_tokens: 90,
        },
      },
    });
    out({
      type: "result",
      is_error: false,
      modelUsage: {
        "other-model": { contextWindow: 1000 },
        "test-model": { contextWindow: 500000 },
      },
    });
  }
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (dialect === "antigravity") {
    if (m.event !== "user" || typeof m.message?.content !== "string") return;
    const text = m.message.content;
    const flag = (name) =>
      process.argv.includes(name)
        ? process.argv[process.argv.indexOf(name) + 1]
        : undefined;
    const conversation = process.argv.includes("--conversation")
      ? flag("--conversation")
      : "81519a41-d90e-44ed-8751-6896089148c7";
    const trace = {
      argv: process.argv.slice(3),
      input: m,
      pid: process.pid,
      hook: Object.fromEntries(
        ["NODE", "SCRIPT", "URL", "TOKEN"].map((key) => [
          key,
          process.env["CODEBIT_HOOK_" + key],
        ]),
      ),
    };
    if (process.env.CODEBIT_AGY_TRACE)
      writeFileSync(process.env.CODEBIT_AGY_TRACE, JSON.stringify(trace));
    const step = (update) =>
      out({
        event: "step_update",
        step_update: { conversation_id: conversation, ...update },
      });
    const tool = (index, name, parameters, state = "DONE", extra = {}) =>
      step({
        step_index: index,
        state,
        step_type: "tool",
        tool_name: name,
        duration_seconds: 0.05,
        tool_info: { name, parameters, ...extra },
      });
    out({
      event: "init",
      conversation_id: conversation,
      init: {
        model: flag("--model"),
        cwd: process.cwd(),
        tools: ["run_command"],
        permission_mode: "always-proceed",
      },
    });
    step({ step_index: 0, state: "DONE", step_type: "user_input" });
    // Keep running even after stdin closes: interrupt must kill this process.
    if (text.includes("HOLD")) {
      setInterval(() => {}, 1000);
      return;
    }
    if (text.includes("FAILTURN") || text.includes("FAILSHORT")) {
      process.stdout.write(
        JSON.stringify({
          event: "result",
          result: {
            conversation_id: conversation,
            status: "ERROR",
            ...(text.includes("FAILTURN")
              ? { error: "Falha informada no result." }
              : {}),
          },
        }) + "\n",
        () =>
          process.stderr.write(
            'AGY_ERROR: {"short_error":"Falha curta do agy.","status":"UNKNOWN"}\n',
            () => process.exit(3),
          ),
      );
      return;
    }
    let response = "PITANGA\n";
    if (text.includes("ECHO")) response = text;
    if (text.includes("OPTIONS")) response = JSON.stringify(trace);
    if (text.includes("STREAM")) {
      step({
        step_index: 1,
        state: "DONE",
        step_type: "agent_response",
        duration_seconds: 3.6,
        usage: { input_tokens: 7126, output_tokens: 44, total_tokens: 7170 },
      });
      const cmd = {
        CommandLine: "npm test",
        toolSummary: "testar",
        WaitMsBeforeAsync: 10,
      };
      tool(2, "run_command", cmd, "ACTIVE");
      tool(2, "run_command", cmd);
      tool(3, "run_command", { CommandLine: "echo oi" }, "ERROR", {
        error: { type: "TOOL_ERROR", message: "permission denied" },
      });
      const parameters = {
        Arguments: {},
        ServerName: "codebit_probe",
        ToolName: "probe_echo",
      };
      tool(4, "call_mcp_tool", parameters, "ACTIVE");
      tool(4, "call_mcp_tool", parameters, "DONE", { output: "PITANGA" });
      tool(6, "write_file", { Path: "src/new.ts" }, "ACTIVE");
      tool(6, "write_file", { Path: "src/new.ts" });
      tool(7, "edit_file", { Path: "src/edited.ts" });
    }
    if (/PLAN(FILE|MISSING|OUTSIDE)/.test(text)) {
      // Only tests that explicitly isolate HOME may create plan files.
      if (
        resolve(homedir()) !== resolve(process.env.CODEBIT_AGY_TEST_HOME || ".")
      )
        throw new Error(
          "O plano do fixture exige uma pasta pessoal temporária.",
        );
      const brain = join(
        homedir(),
        ".gemini",
        "antigravity-cli",
        "brain",
        conversation,
      );
      const path = join(
        text.includes("PLANOUTSIDE") ? process.cwd() : brain,
        "implementation_plan.md",
      );
      if (!text.includes("PLANMISSING")) {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(
          path,
          "# Plano do Antigravity\n\n1. Cobrir a integração.\n",
        );
      }
      tool(8, "write_file", { Path: path });
      response = "Plano pronto na conversa.";
    }
    if (text.includes("PLANREPLY"))
      response = "# Plano na resposta\n\n1. Testar.";
    const finishAgy = () => {
      const split = text.includes("STREAM")
        ? 5
        : Math.ceil(response.length / 2);
      step({
        step_index: 5,
        state: "ACTIVE",
        step_type: "agent_response",
        text_delta: response.slice(0, split),
      });
      step({
        step_index: 5,
        state: "DONE",
        step_type: "agent_response",
        text_delta: response.slice(split),
        duration_seconds: 2.1,
        usage: {
          input_tokens: 7406,
          output_tokens: 3,
          thinking_tokens: 20,
          cache_read_tokens: 100,
          total_tokens: 7529,
        },
      });
      // STALEERROR: the answer ends the turn, yet the result repeats an API
      // error the CLI already retried, as Antigravity CLI 1.4 does.
      // ERRORAFTER: a model call fails after the answer.
      if (text.includes("ERRORAFTER"))
        step({
          step_index: 6,
          state: "DONE",
          step_type: "error_message",
          error: "API error (attempt 3): UNAVAILABLE (code 503)",
        });
      if (text.includes("STALEERROR") || text.includes("ERRORAFTER")) {
        process.stdout.write(
          JSON.stringify({
            event: "result",
            result: {
              conversation_id: conversation,
              status: "ERROR",
              response,
              error:
                "API error (attempt 1): UNAVAILABLE (code 503): The service is currently unavailable.",
            },
          }) + "\n",
          () =>
            process.stderr.write(
              'AGY_ERROR: {"short_error":"API error","status":"UNKNOWN"}\n',
              () => process.exit(3),
            ),
        );
        return;
      }
      out({
        event: "result",
        result: {
          conversation_id: conversation,
          status: "SUCCESS",
          response,
          duration_seconds: 8.2,
          num_turns: 1,
          usage: {
            input_tokens: 21825,
            output_tokens: 81,
            total_tokens: 21906,
          },
        },
      });
    };
    if (text.includes("SLOW")) setTimeout(finishAgy, 200);
    else finishAgy();
    return;
  }
  if (line.includes("THINK")) thinking = true;
  if (dialect === "devin") {
    const reply = (result) => out({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize")
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
    if (m.method === "session/new") {
      reply({ sessionId: "native-devin", configOptions: devinModels });
      devinUpdate({
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "compact", description: "Compacta", input: { hint: "" } },
        ],
      });
    }
    if (m.method === "session/load") {
      devinUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "REPLAY" },
      });
      reply({ configOptions: devinModels });
    }
    if (m.method === "session/set_config_option") {
      if (m.params.configId === "model") {
        if (!devinModels[0].options.some(o => o.value === m.params.value)) {
          out({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Invalid params", data: `Invalid model: ${m.params.value}` } });
          return;
        }
        devin.model = m.params.value;
      } else devin.effort = m.params.value;
      reply({ configOptions: [...devinModels, { id: "thought_level", options: ["medium", "high", "max"].map(value => ({ value })) }] });
    }
    if (m.method === "session/set_mode") {
      devin.mode = m.params.modeId;
      reply({});
    }
    if (m.method === "session/prompt") {
      devin.prompt = m.id;
      const text = m.params.prompt[0].text;
      const delay = respondTo(text, { mode: devin.mode, model: devin.model, ...(devin.effort ? { effort: devin.effort } : {}) });
      if (text.includes("EDIT"))
        devinUpdate({
          sessionUpdate: "tool_call",
          title: "Edit src/shared.ts",
          kind: "edit",
          locations: [{ path: "src/shared.ts" }],
        });
      if (text.includes("HOLD")) return;
      if (text.includes("APPROVE"))
        out({
          jsonrpc: "2.0",
          id: 901,
          method: "session/request_permission",
          params: {
            sessionId: "native-devin",
            toolCall: { title: "Ran npm", rawInput: { command: "npm test" } },
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
        });
      else setTimeout(devinFinish, delay);
    }
    if (m.id === 901 && m.result) {
      devinUpdate({
        sessionUpdate: "tool_call",
        title: "decision:" + m.result.outcome.optionId,
      });
      devinFinish();
    }
    if (m.method === "session/cancel")
      out({
        jsonrpc: "2.0",
        id: devin.prompt,
        result: { stopReason: "cancelled" },
      });
    return;
  }
  if (dialect === "codex") {
    if (m.method === "collision") {
      out({
        id: m.id,
        method: "item/commandExecution/requestApproval",
        params: { command: "test" },
      });
      out({ id: m.id, result: { ok: true } });
    }
    if (m.method === "initialize")
      out({ id: m.id, result: { userAgent: "fake" } });
    if (m.method === "modelProvider/capabilities/read")
      out({
        id: m.id,
        result: {
          namespaceTools: false,
          imageGeneration: true,
          webSearch: false,
        },
      });
    if (m.method === "thread/start" && m.params.ephemeral) imageThread = true;
    if (imageThread && m.method === "turn/start") {
      out({ id: m.id, result: { turn: { id: "turn-1" } } });
      const text = m.params.input[0].text;
      const images = m.params.input.filter((i) => i.type === "localImage");
      // A compliant model passes the marked prompt on, plus the lines after
      // it; REWRITE plays one that writes its own.
      const marked = text.match(/<<<PROMPT\n([\s\S]*?)\nPROMPT>>>/);
      const revised = text.includes("REWRITE")
        ? "versão reescrita pelo modelo"
        : marked
          ? [marked[1], text.slice(marked.index + marked[0].length).trim()]
              .filter(Boolean)
              .join("\n")
          : text;
      if (text.includes("HOLD")) return;
      if (text.includes("EMPTY_DETAIL")) {
        out({
          method: "item/completed",
          params: {
            item: {
              type: "imageGeneration",
              id: "empty-image",
              status: "failed",
              result: "",
              savedPath: null,
              failure: null,
              revisedPrompt: "PRIVATE_PROMPT_NOT_FOR_LOGS",
            },
          },
        });
        setTimeout(() => {
          out({
            method: "item/completed",
            params: {
              item: {
                type: "agentMessage",
                id: "explanation",
                text: "Serviço temporariamente indisponível. Authorization: Bearer sk-test-private-token",
              },
            },
          });
          out({
            method: "turn/completed",
            params: { turn: { id: "turn-1", status: "completed" } },
          });
        }, 100);
        return;
      }
      const item = {
        type: "imageGeneration",
        id: "image-1",
        status: "completed",
        revisedPrompt: revised,
        // Edits echo the references, in order, so tests can verify them.
        result: images.length
          ? Buffer.concat(images.map((i) => readFileSync(i.path))).toString(
              "base64",
            )
          : png,
        failure: text.includes("LIMIT")
          ? { type: "usageLimitExceeded", limitId: "images", resetsAt: null }
          : null,
      };
      // EFFORT: only a low-effort turn produces the image.
      const noImage =
        text.includes("NOIMAGE") ||
        (text.includes("EFFORT") && m.params.effort !== "low");
      if (!noImage) {
        out({
          method: "item/started",
          params: { item: { ...item, status: "in_progress", result: "" } },
        });
        out({ method: "item/completed", params: { item } });
      }
      out({
        method: "turn/completed",
        params: { turn: { id: "turn-1", status: "completed" } },
      });
      return;
    }
    if (m.method === "thread/start" || m.method === "thread/resume")
      threadParams = m.params;
    if (m.method === "thread/start" || m.method === "thread/resume")
      out({
        id: m.id,
        result: { thread: { id: m.params.threadId || "native-codex" } },
      });
    if (m.method === "account/rateLimits/read")
      out({
        id: m.id,
        result: {
          rateLimits: {
            primary: {
              usedPercent: 42,
              windowDurationMins: 300,
              resetsAt: 1790000000,
            },
            secondary: {
              usedPercent: 99,
              windowDurationMins: 10080,
              resetsAt: 1790500000,
            },
            planType: "pro",
            credits: { hasCredits: true, unlimited: false, balance: "12" },
          },
        },
      });
    if (m.method === "skills/list")
      out({
        id: m.id,
        result: {
          data: [
            {
              cwd: m.params.cwds[0],
              errors: [],
              skills: [
                {
                  name: "revisar",
                  description: "Revisa o código",
                  path: "C:/skills/revisar/SKILL.md",
                  enabled: true,
                },
                {
                  name: "desligada",
                  description: "",
                  path: "x",
                  enabled: false,
                },
              ],
            },
          ],
        },
      });
    if (m.method === "model/list")
      out({
        id: m.id,
        result: {
          data: [
            {
              model: "test-model",
              displayName: "Test model",
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [
                { reasoningEffort: "low" },
                { reasoningEffort: "medium" },
                { reasoningEffort: "high" },
              ],
            },
          ],
          nextCursor: null,
        },
      });
    if (m.method === "turn/start") {
      out({ id: m.id, result: { turn: { id: "turn-1" } } });
      out({ method: "turn/started", params: { turn: { id: "turn-1" } } });
      const text = m.params.input[0].text;
      if (text.includes("SUBSCRIPTION_QUOTA") && !process.env.CODEX_API_KEY) {
        out({ method: "turn/completed", params: { turn: { id: "turn-1", status: "failed", error: { message: "Subscription exhausted", codexErrorInfo: "usageLimitExceeded" } } } });
        return;
      }
      if (text.includes("OPTIONS"))
        responseText = JSON.stringify({
          model: m.params.model,
          effort: m.params.effort || null,
        });
      const delay = respondTo(text, {
        sandbox: threadParams.sandbox,
        approvalPolicy: threadParams.approvalPolicy,
      });
      if (text.includes("GUIDE"))
        responseText = threadParams.developerInstructions;
      // Whether the thread came with Codex's own sub-agents turned off.
      if (text.includes("DELEGATION"))
        responseText = JSON.stringify({
          off:
            threadParams.config?.["agents.enabled"] === false &&
            threadParams.config?.["features.multi_agent"] === false,
          instructed: threadParams.developerInstructions.includes(
            "Não use subagentes",
          ),
        });
      // The model provider of the thread and the -c overrides it came with.
      if (text.includes("PROVIDER"))
        responseText = JSON.stringify({
          modelProvider: threadParams.modelProvider,
          model: m.params.model ?? threadParams.model ?? null,
          overrides: process.argv.filter((_, i, all) => all[i - 1] === "-c"),
          keyInEnv: !!process.env.VENICE_API_KEY,
        });
      if (text.includes("WHERE"))
        responseText = JSON.stringify({
          resumed: threadParams.threadId ?? null,
          cwd: threadParams.cwd ?? process.cwd(),
        });
      if (text.includes("BACKGROUND")) {
        const item = {
          type: "commandExecution",
          id: "bg-cmd",
          command: "npm run dev",
        };
        out({
          method: "item/started",
          params: { item: { ...item, status: "inProgress" } },
        });
        setTimeout(() => {
          out({
            method: "item/completed",
            params: { item: { ...item, status: "completed" } },
          });
        }, 300);
      }
      // A sub-agent thread whose turn ends before the main one.
      if (text.includes("CHILD"))
        for (const method of [
          "turn/started",
          "item/agentMessage/delta",
          "turn/completed",
        ])
          out({
            method,
            params: {
              threadId: "child-1",
              turn: { id: "turn-child" },
              delta: "FILHO",
            },
          });
      if (text.includes("SKILLS"))
        responseText = JSON.stringify(
          m.params.input.filter((i) => i.type === "skill"),
        );
      if (text.includes("EDIT"))
        out({
          method: "item/started",
          params: {
            item: {
              type: "fileChange",
              id: "edit-1",
              changes: [{ path: "src/shared.ts", kind: "update" }],
            },
          },
        });
      // LOOP: the same download over and over, like an agent whose download
      // never arrives. TDD: the tests again after each edit, which is fine.
      if (text.includes("LOOP") || text.includes("TDD")) {
        const tdd = text.includes("TDD");
        let n = 0;
        const step = () => {
          if (n++ >= 6) return tdd ? finish() : undefined;
          const command = tdd
            ? "npm test"
            : "Start-Process https://exemplo.com/arquivo.zip";
          const run = { type: "commandExecution", id: `loop-${n}`, command };
          out({
            method: "item/started",
            params: { item: { ...run, status: "inProgress" } },
          });
          out({
            method: "item/completed",
            params: { item: { ...run, status: "completed", exitCode: 0 } },
          });
          if (tdd) {
            const edit = {
              type: "fileChange",
              id: `edit-${n}`,
              changes: [{ path: "src/a.ts", kind: "update" }],
            };
            out({ method: "item/started", params: { item: edit } });
            out({
              method: "item/completed",
              params: { item: { ...edit, status: "completed" } },
            });
          }
          setTimeout(step, 20);
        };
        step();
        return;
      }
      // PLANITEM: a native Codex plan item.
      if (text.includes("PLANITEM"))
        out({
          method: "item/completed",
          params: {
            item: {
              type: "plan",
              id: "plan-1",
              text: "# Plano do Codex\n\n1. etapa",
            },
          },
        });
      if (text.includes("FAILTURN")) {
        out({
          method: "turn/completed",
          params: {
            turn: { id: "turn-1", error: { message: "Falha simulada." } },
          },
        });
        return;
      }
      if (text.includes("HOLD")) return;
      if (text.includes("IMAGE"))
        out({
          method: "item/completed",
          params: {
            item: {
              type: "imageGeneration",
              status: "completed",
              revisedPrompt: "um raio verde",
              result: png,
              failure: null,
            },
          },
        });
      if (text.includes("LIMITS"))
        out({
          method: "account/rateLimits/updated",
          params: {
            rateLimits: {
              primary: null,
              secondary: { usedPercent: 100, windowDurationMins: 10080 },
            },
          },
        });
      if (text.includes("TWO")) {
        for (const delta of ["um", "dois"]) {
          out({
            method: "item/started",
            params: { item: { type: "agentMessage" } },
          });
          out({ method: "item/agentMessage/delta", params: { delta } });
        }
        out({
          method: "turn/completed",
          params: { turn: { id: "turn-1", status: "completed" } },
        });
        return;
      }
      if (text.includes("ELICIT"))
        out({
          id: 900,
          method: "mcpServer/elicitation/request",
          params: {
            serverName: "codebit_agents",
            mode: "form",
            _meta: { codex_approval_kind: "mcp_tool_call", tool_params: {} },
            message:
              'Allow the codebit_agents MCP server to run tool "run_subagents"?',
            requestedSchema: { type: "object", properties: {} },
          },
        });
      else if (text.includes("APPROVE")) {
        out({
          id: 900,
          method: "item/commandExecution/requestApproval",
          // APPROVE:<command> asks about that command.
          params: {
            command: text.includes("APPROVE:")
              ? text.split("APPROVE:")[1].trim()
              : "npm test",
            cwd: process.cwd(),
          },
        });
        pending = "approve";
      } else setTimeout(finish, delay);
    }
    if (m.id === 900 && m.result) {
      out({
        method: "item/started",
        params: {
          item: {
            type: "commandExecution",
            command: "decision:" + (m.result.decision ?? m.result.action),
          },
        },
      });
      finish();
    }
    if (m.method === "turn/interrupt") out({ id: m.id, result: {} });
    // A steered message joins the turn in progress, which then completes.
    if (m.method === "turn/steer") {
      out({ id: m.id, result: { turnId: m.params.expectedTurnId } });
      responseText = "steer:" + m.params.input[0].text;
      setTimeout(finish, 30);
    }
  } else {
    if (m.type === "control_request") {
      const r = m.request;
      if (r.subtype === "set_permission_mode") permissionMode = r.mode;
      if (r.subtype === "initialize")
        hookIds = r.hooks?.PreToolUse?.[0]?.hookCallbackIds ?? [];
      out({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: m.request_id,
          response:
            r.subtype === "get_context_usage"
              ? noContext
                ? {}
                : contextUsage
              : r.subtype === "initialize"
                ? {
                    models: [
                      {
                        value: "test-model",
                        displayName: "Test model",
                        supportsEffort: true,
                        supportedEffortLevels: ["low", "medium", "high"],
                      },
                    ],
                    commands: [
                      {
                        name: "revisar",
                        description: "Revisa o código",
                        argumentHint: "[arquivo]",
                      },
                    ],
                  }
                : {},
        },
      });
    }
    if (m.type === "user") {
      const text = m.message.content[0].text;
      if (text.includes("NOCONTEXT")) noContext = true;
      // ORPHAN: a session that stopped abruptly with background work comes
      // back reporting it stopped, in a turn of its own that ends in an empty
      // result before our message is taken.
      if (text.includes("ORPHAN")) {
        out({
          type: "system",
          subtype: "task_notification",
          task_id: "orfa",
          status: "stopped",
        });
        out({ type: "system", subtype: "init", session_id: "native-claude" });
        out({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "",
        });
      }
      if (process.argv.includes("--replay-user-messages") && m.uuid)
        out({ type: "user", message: m.message, uuid: m.uuid, isReplay: true });
      out({
        type: "system",
        subtype: "init",
        session_id: "native-claude",
        model: "test-model",
      });
      userMessages++;
      if (text.includes("SUBSCRIPTION_QUOTA") && !process.env.ANTHROPIC_API_KEY) {
        out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(Date.now() / 1000) + 60 } });
        out({ type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text: "Subscription exhausted" }] } });
        out({ type: "result", is_error: true, errors: ["Subscription exhausted"] });
        return;
      }
      if (text.includes("COUNT")) responseText = `mensagens:${userMessages}`;
      const flag = (name) =>
        process.argv.includes(name)
          ? process.argv[process.argv.indexOf(name) + 1]
          : null;
      if (text.includes("OPTIONS"))
        responseText = JSON.stringify({
          model: flag("--model"),
          effort: flag("--effort"),
          ...(flag("--thinking-display")
            ? { thinkingDisplay: flag("--thinking-display") }
            : {}),
        });
      const delay = respondTo(text, {
        permissionMode: permissionMode ?? flag("--permission-mode"),
        dangerous: process.argv.includes(
          "--allow-dangerously-skip-permissions",
        ),
      });
      if (text.includes("GUIDE")) responseText = flag("--append-system-prompt");
      // Whether the session came with Claude's own sub-agents turned off.
      if (text.includes("DELEGATION")) {
        const at = process.argv.indexOf("--disallowedTools");
        responseText = JSON.stringify({
          off:
            at >= 0 &&
            process.argv[at + 1] === "Agent" &&
            process.argv[at + 2] === "Task",
          instructed: flag("--append-system-prompt").includes(
            "Não use subagentes",
          ),
        });
      }
      if (text.includes("BACKGROUND") || text.includes("BGWAIT")) {
        out({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [{ task_id: "bg-1", task_type: "local_agent" }],
        });
        out({
          type: "assistant",
          parent_tool_use_id: "toolu-sub",
          message: {
            content: [
              { type: "text", text: "SUBAGENT" },
              { type: "tool_use", name: "Bash", input: { command: "sleep 1" } },
            ],
          },
        });
        responseText = "iniciado";
        setTimeout(finish, 20);
        // When the work ends, Claude starts a turn on its own to report it.
        if (text.includes("BACKGROUND"))
          setTimeout(() => {
            out({
              type: "system",
              subtype: "background_tasks_changed",
              tasks: [],
            });
            out({
              type: "system",
              subtype: "init",
              session_id: "native-claude",
              model: "test-model",
            });
            responseText = "concluído em segundo plano";
            finish();
          }, 300);
        return;
      }
      if (text.includes("EDIT"))
        out({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                name: "Edit",
                input: { file_path: "src/shared.ts" },
              },
            ],
          },
        });
      if (text.includes("HOLD")) return;
      // Local command: answers without calling the model.
      if (text === "/usage") {
        out({
          type: "result",
          is_error: false,
          result: [
            "Current session: 27% used · resets Sep 25, 7:29pm (America/Sao_Paulo)",
            "Current week (all models): 40% used · resets Sep 26, 10:59pm (America/Sao_Paulo)",
            "Current week (Fable): 0% used · resets Sep 26, 11pm (America/Sao_Paulo)",
          ].join("\n"),
        });
        return;
      }
      if (text.includes("LIMITS"))
        out({
          type: "rate_limit_event",
          rate_limit_info: {
            unifiedWindows: {
              five_hour: { utilization: 0.5, resetsAt: 1790375400 },
              seven_day: { utilization: 0.41, resetsAt: 1790474400 },
            },
          },
        });
      // REPEAT: the same command with a new description each time, as the
      // real Claude does.
      if (text.includes("REPEAT")) {
        for (let i = 0; i < 6; i++)
          out({
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: `r${i}`,
                  name: "Bash",
                  input: {
                    command: "curl -O https://exemplo.com/arquivo.zip",
                    description: `Tentativa ${i + 1} de baixar o arquivo`,
                  },
                },
              ],
            },
          });
        return;
      }
      // FAILS: different commands, every one failing.
      if (text.includes("FAILS")) {
        for (let i = 0; i < 7; i++) {
          out({
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: `t${i}`,
                  name: "Bash",
                  input: { command: `baixar parte ${i}` },
                },
              ],
            },
          });
          out({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: `t${i}`,
                  is_error: true,
                  content: "falhou",
                },
              ],
            },
          });
        }
        return;
      }
      if (text.includes("QUESTION")) {
        out({
          type: "control_request",
          request_id: "question-1",
          request: {
            subtype: "can_use_tool",
            tool_name: "AskUserQuestion",
            input: {
              questions: [
                {
                  question: "Qual opção?",
                  options: [{ label: "A" }, { label: "B" }],
                },
              ],
            },
          },
        });
      } else if (text.includes("PLAN") && !text.includes("EXITPLAN")) {
        // The plan Claude writes to a .md file and hands over to leave plan mode.
        const planFilePath = join(tmpdir(), `codebit-plano-${process.pid}.md`);
        const plan = "# Plano de teste\n\n- passo um\n- passo dois";
        writeFileSync(planFilePath, plan);
        out({
          type: "control_request",
          request_id: "plan-1",
          request: {
            subtype: "can_use_tool",
            tool_name: "ExitPlanMode",
            input: { plan, planFilePath },
          },
        });
      } else if (/DELETE(ASK)?:/.test(text)) {
        const [, ask, command] = /DELETE(ASK)?:(.*)/s.exec(text);
        askAfterHook = ask ? command.trim() : "";
        if (!hookIds.length) {
          responseText = "sem gancho";
          setTimeout(finish, delay);
        } else
          out({
            type: "control_request",
            request_id: "hook-1",
            request: {
              subtype: "hook_callback",
              callback_id: hookIds[0],
              input: {
                hook_event_name: "PreToolUse",
                tool_name: "Bash",
                tool_input: { command: command.trim() },
              },
            },
          });
      } else if (text.includes("APPROVE") || text.includes("EXITPLAN")) {
        out({
          type: "control_request",
          request_id: text.includes("EXITPLAN") ? "exitplan-1" : "approval-1",
          request: {
            subtype: "can_use_tool",
            tool_name: text.includes("EXITPLAN") ? "ExitPlanMode" : "Bash",
            input: { command: "npm test" },
          },
        });
      } else setTimeout(finish, delay);
    }
    // Refusing to leave plan mode: its message becomes the answer.
    if (m.type === "control_response") {
      if (m.response.request_id === "exitplan-1")
        responseText = m.response.response.message;
      if (m.response.request_id === "hook-1") {
        const hook = m.response.response?.hookSpecificOutput;
        if (askAfterHook && hook?.permissionDecision === "allow") {
          out({
            type: "control_request",
            request_id: "approval-2",
            request: {
              subtype: "can_use_tool",
              tool_name: "Bash",
              input: { command: askAfterHook },
            },
          });
          askAfterHook = "";
          return;
        }
        responseText =
          hook?.permissionDecision === "deny"
            ? `bloqueado: ${hook.permissionDecisionReason}`
            : hook?.permissionDecision === "allow"
              ? "permitido"
              : "liberado";
      }
      if (m.response.request_id === "approval-2")
        responseText = `de novo: ${m.response.response.behavior}`;
      finish();
    }
  }
});
