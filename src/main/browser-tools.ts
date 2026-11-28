export type BrowserToolName =
  | "browser_open"
  | "browser_state"
  | "browser_read"
  | "browser_click"
  | "browser_type"
  | "browser_press"
  | "browser_scroll"
  | "browser_screenshot"
  | "browser_request_human";

export const browserToolNames: BrowserToolName[] = [
  "browser_open",
  "browser_state",
  "browser_read",
  "browser_click",
  "browser_type",
  "browser_press",
  "browser_scroll",
  "browser_screenshot",
  "browser_request_human",
];

export const browserTools = [
  {
    name: "browser_open",
    description:
      "Abre uma URL (http:// ou https://) no Navegador interno do Codebit. Inicia o navegador automaticamente se estiver parado. Use newTab=true para abrir em nova aba.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Endereço web completo começando com http:// ou https://.",
        },
        newTab: {
          type: "boolean",
          description: "Quando true, abre o endereço em uma nova aba.",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_state",
    description:
      "Retorna o estado atual do Navegador interno (URL, título, abas abertas, se está em Modo Manual) e uma lista resumida dos elementos interativos visíveis na página (botões, links, campos de texto).",
    inputSchema: {
      type: "object",
      properties: {
        maxElements: {
          type: "integer",
          minimum: 5,
          maximum: 120,
          description: "Quantidade máxima de elementos interativos retornados (padrão 50).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_read",
    description:
      "Lê o texto visível da página atual do Navegador interno (ou de um seletor CSS específico).",
    inputSchema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description: "Seletor CSS opcional para limitar a leitura.",
        },
        maxChars: {
          type: "integer",
          minimum: 200,
          maximum: 40000,
          description: "Limite de caracteres retornados (padrão 12000).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_click",
    description:
      "Clica em um elemento na página atual do Navegador interno usando seletor CSS, texto visível ou coordenadas (x, y) no viewport.",
    inputSchema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description: "Seletor CSS do elemento a clicar.",
        },
        text: {
          type: "string",
          description: "Texto visível aproximado de um botão ou link.",
        },
        x: {
          type: "number",
          description: "Coordenada X no viewport (usada com y).",
        },
        y: {
          type: "number",
          description: "Coordenada Y no viewport (usada com x).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_type",
    description:
      "Digita texto em um campo da página atual do Navegador interno. Opcionalmente limpa o campo antes e pressiona Enter ao final.",
    inputSchema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description: "Seletor CSS do campo de texto (se omitido, digita no elemento focado).",
        },
        text: {
          type: "string",
          description: "Texto a digitar.",
        },
        clear: {
          type: "boolean",
          description: "Quando true, substitui o conteúdo atual do campo.",
        },
        submit: {
          type: "boolean",
          description: "Quando true, pressiona Enter após digitar.",
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_press",
    description:
      "Pressiona uma tecla no Navegador interno (ex.: Enter, Escape, Tab, ArrowDown, PageDown).",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Nome da tecla no padrão Playwright/DOM.",
        },
      },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_scroll",
    description: "Rola a página atual do Navegador interno na vertical e/ou horizontal.",
    inputSchema: {
      type: "object",
      properties: {
        deltaY: {
          type: "number",
          description: "Pixels na vertical (positivo desce, negativo sobe). Padrão 500.",
        },
        deltaX: {
          type: "number",
          description: "Pixels na horizontal (padrão 0).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_screenshot",
    description:
      "Captura uma imagem atual do viewport do Navegador interno para inspeção visual.",
    inputSchema: {
      type: "object",
      properties: {
        fullPage: {
          type: "boolean",
          description: "Quando true, captura a página inteira (padrão false).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_request_human",
    description:
      "Pausa a automação, ativa o Modo Manual no Navegador interno e pede ao usuário para assumir (login, OAuth, 2FA, CAPTCHA, verificação humana ou confirmação). Aguarda o usuário clicar em Continuar no chat.",
    inputSchema: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Motivo claro do que o usuário precisa fazer no navegador.",
        },
        url: {
          type: "string",
          description: "URL opcional para abrir antes de passar o controle ao usuário.",
        },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
];

export function validateBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4000) {
    throw new Error("URL inválida para o navegador.");
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`URL inválida: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Protocolo bloqueado no navegador interno (${parsed.protocol}). Use apenas http:// ou https://.`,
    );
  }
  return parsed.toString();
}

export function validateBrowserCall(payload: any): void {
  if (
    !payload ||
    typeof payload !== "object" ||
    !browserToolNames.includes(payload.tool)
  ) {
    throw new Error("Ferramenta do navegador inválida.");
  }
  const a = payload.args ?? {};
  if (typeof a !== "object" || Array.isArray(a)) {
    throw new Error("Parâmetros do navegador inválidos.");
  }
  const str = (v: unknown, max: number) =>
    v === undefined || (typeof v === "string" && v.length <= max);
  const num = (v: unknown, min: number, max: number) =>
    v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max);

  switch (payload.tool as BrowserToolName) {
    case "browser_open":
      if (typeof a.url !== "string") throw new Error("Informe a URL.");
      validateBrowserUrl(a.url);
      if (a.newTab !== undefined && typeof a.newTab !== "boolean")
        throw new Error("newTab deve ser booleano.");
      return;
    case "browser_state":
      if (!num(a.maxElements, 5, 120))
        throw new Error("maxElements deve ficar entre 5 e 120.");
      return;
    case "browser_read":
      if (!str(a.selector, 1000) || !num(a.maxChars, 200, 40000))
        throw new Error("Parâmetros de leitura inválidos.");
      return;
    case "browser_click": {
      const hasCoords = a.x !== undefined || a.y !== undefined;
      if (
        !str(a.selector, 1000) ||
        !str(a.text, 500) ||
        !num(a.x, 0, 10000) ||
        !num(a.y, 0, 10000)
      )
        throw new Error("Parâmetros de clique inválidos.");
      if (!a.selector && !a.text && !(typeof a.x === "number" && typeof a.y === "number"))
        throw new Error("Informe selector, text ou coordenadas (x, y) para clicar.");
      if (hasCoords && (typeof a.x !== "number" || typeof a.y !== "number"))
        throw new Error("Informe tanto x quanto y.");
      return;
    }
    case "browser_type":
      if (
        typeof a.text !== "string" ||
        a.text.length > 20000 ||
        !str(a.selector, 1000) ||
        (a.clear !== undefined && typeof a.clear !== "boolean") ||
        (a.submit !== undefined && typeof a.submit !== "boolean")
      )
        throw new Error("Parâmetros de digitação inválidos.");
      return;
    case "browser_press":
      if (typeof a.key !== "string" || !a.key.trim() || a.key.length > 64)
        throw new Error("Informe uma tecla válida.");
      return;
    case "browser_scroll":
      if (!num(a.deltaY, -20000, 20000) || !num(a.deltaX, -20000, 20000))
        throw new Error("Parâmetros de rolagem inválidos.");
      return;
    case "browser_screenshot":
      if (a.fullPage !== undefined && typeof a.fullPage !== "boolean")
        throw new Error("fullPage deve ser booleano.");
      return;
    case "browser_request_human":
      if (typeof a.reason !== "string" || !a.reason.trim() || a.reason.length > 2000)
        throw new Error("Informe o motivo (reason) para solicitar ação humana.");
      if (a.url !== undefined) {
        if (typeof a.url !== "string") throw new Error("url inválida.");
        validateBrowserUrl(a.url);
      }
      return;
  }
}
