import type { AgentId } from "./types";

export type StudioFormatId =
  | "pixel"
  | "longo"
  | "cortes"
  | "dados"
  | "narrado"
  | "cartoon"
  | "dossie"
  | "biblico"
  | "experimento";

export interface StudioFormat {
  id: StudioFormatId;
  name: string;
  icon: string;
  summary: string;
  aspect: string;
  stages: string[];
  category: string;
  guidelines: string[];
  noOrientationHint?: string;
}

export const STUDIO_FORMATS: Record<StudioFormatId, StudioFormat> = {
  pixel: {
    id: "pixel",
    name: "Adaptação em pixel",
    icon: "🧱",
    summary:
      "Short vertical em pixel art com animação, ritmo dinâmico e trilha.",
    aspect: "vertical 1080×1920 (Short)",
    stages: ["Roteiro", "Elenco", "Cenas", "Áudio", "Render", "Capa"],
    category: "1",
    guidelines: [
      "Pixel art fiel à obra; cores pela referência colorida do anime, nunca de memória.",
      "Textos e balões legíveis no celular; trilha contínua seguindo o tom de cada cena.",
      "Mantenha o nível técnico e o pipeline da série, mas crie a coreografia, os golpes e o clímax sob medida para o tema do vídeo.",
    ],
  },
  longo: {
    id: "longo",
    name: "Recontagem longa",
    icon: "📜",
    summary:
      "Vídeo horizontal (~10 min) que reconta um arco inteiro fechado em pixel art.",
    aspect: "horizontal 1920×1080 (vídeo longo, ~10 min)",
    stages: [
      "Análise",
      "Roteiro",
      "Elenco",
      "Cenas",
      "Trilha",
      "Render",
      "Capa",
    ],
    category: "1",
    guidelines: [
      "Horizontal 1920×1080: monte sempre em 16:9 e confira o arquivo final com ffprobe.",
      "Cada vídeo fecha o arco escolhido por completo; inclua capítulos por ato na descrição.",
      "Balões + narrador em texto, sem voz, salvo pedido explícito do usuário.",
    ],
  },
  cortes: {
    id: "cortes",
    name: "Cortes de live",
    icon: "✂️",
    summary:
      "Cada episódio é uma live: baixar, transcrever, garimpar momentos e renderizar lote de Shorts.",
    aspect: "Shorts verticais 1080×1920",
    stages: ["Fonte", "Transcrição", "Garimpo", "Render", "Shorts"],
    category: "20",
    guidelines: [
      "Ganchos honestos: só o que a tela ou a fala confirmam (confira nos quadros).",
      "Palavrão liberado na escolha dos momentos e na legenda; título e descrição limpos.",
      "Crédito do streamer em todo Short e na descrição, pelo @ em texto (sem links externos em Short).",
    ],
  },
  dados: {
    id: "dados",
    name: "Dados em movimento",
    icon: "📊",
    summary:
      "Bar chart race e corridas de números: pesquisa de dados com fonte, gráfico animado e trilha.",
    aspect: "horizontal 1920×1080 e/ou Short vertical 1080×1920",
    stages: ["Pesquisa", "Dados", "Gráfico", "Trilha", "Render", "Capa"],
    category: "27",
    guidelines: [
      "Pesquise os dados primeiro em fontes confiáveis; deixe fonte e métrica no rodapé e na descrição.",
      "Padrão do canal: música + efeitos, sem narração (salvo pedido).",
      "Pergunta-gancho no início, ultrapassagens com ritmo e final com photo finish.",
    ],
  },
  narrado: {
    id: "narrado",
    name: "História narrada",
    icon: "🎙️",
    summary:
      "Short com narração (TTS) e legenda sobre um fundo: gameplay próprio, imagens ou cenas.",
    aspect: "vertical 1080×1920 (Short, < 60 s)",
    stages: ["História", "Voz", "Fundo", "Montagem", "Render", "Capa"],
    category: "24",
    guidelines: [
      "Voz natural conferida com Whisper antes de entregar; evite voz robótica.",
      "Varie gancho, título e fundo a cada vídeo.",
    ],
  },
  cartoon: {
    id: "cartoon",
    name: "Cartoon em código",
    icon: "🏺",
    summary:
      "Short narrado com personagens 2D num mundo 3D desenhado por código (three.js).",
    aspect: "vertical 1080×1920 (Short, 30–60 s)",
    stages: ["Fatos", "Roteiro", "Voz", "Planos", "Som", "Render"],
    category: "27",
    noOrientationHint:
      "Sem orientação extra: escolha um tema NOVO (outra época, outra pessoa), fechado em um vídeo.",
    guidelines: [
      "Tudo desenhado em código (three.js + Canvas2D); fatos checados antes do roteiro.",
      "Narração em segunda pessoa (~3 palavras/s); a voz dita o tempo dos planos.",
      "Mantenha a ação fora dos 20% inferiores (interface de Shorts) e finalize em −14 LUFS.",
    ],
  },
  dossie: {
    id: "dossie",
    name: "Dossiê de caso real",
    icon: "🗂️",
    summary:
      "Short de caso real (fatos checados, datas e números) com bonecos 3D por código e HUD.",
    aspect: "vertical 1080×1920 (Short, 45–60 s)",
    stages: ["Fatos", "Roteiro", "Voz", "Planos", "HUD", "Som", "Render"],
    category: "20",
    noOrientationHint:
      "Sem orientação extra: escolha um caso real documentado NOVO e fechado, com fontes primárias.",
    guidelines: [
      "Fatos primeiro: só caso real documentado; data, hora, número e fonte na tela e na descrição.",
      "Veredito ou paradoxo na 1ª frase, virada aos ~10 s, explicação em 2–3 passos.",
      "Temas sensíveis fora do título e da capa; descrição de Short sem links.",
    ],
  },
  biblico: {
    id: "biblico",
    name: "História bíblica animada",
    icon: "🐑",
    summary:
      "Short de história bíblica em cartoon 2D no mundo 3D por código com narradora e vozes.",
    aspect: "vertical 1080×1920 (Short, 85–150 s)",
    stages: ["Texto", "Roteiro", "Vozes", "Planos", "Som", "Render", "Capa"],
    category: "27",
    noOrientationHint:
      "Sem orientação extra: escolha uma história NOVA (encontro de Jesus ou parábola), fechada em um vídeo.",
    guidelines: [
      "Fiel ao texto bíblico e neutra entre católicos e evangélicos; referência na tela.",
      "Gancho de contraste no quadro 0 → cena com diálogo curto → virada para esperança → versículo.",
    ],
  },
  experimento: {
    id: "experimento",
    name: "Experimento",
    icon: "🧪",
    summary: "Formato livre para testes, protótipos e novos estilos.",
    aspect: "conforme o projeto",
    stages: ["Roteiro", "Assets", "Cenas", "Áudio", "Render", "Capa"],
    category: "24",
    guidelines: [],
  },
};

export const STUDIO_FORMAT_LIST: StudioFormat[] = Object.values(STUDIO_FORMATS);

export function initialStudioBible(
  name: string,
  formatId: StudioFormatId,
  language = "pt-BR",
): string {
  const f = STUDIO_FORMATS[formatId] ?? STUDIO_FORMATS.pixel;
  const langLabel = language.toLowerCase().startsWith("pt")
    ? "PT-BR"
    : language.toLowerCase().startsWith("en")
      ? "EN"
      : language.toUpperCase();
  if (f.id === "cortes") {
    return `# ${name} — Bíblia da série (cortes de live)

Cada episódio representa uma live; o agente baixa, transcreve, garimpa os momentos e renderiza os Shorts.

## Streamer e permissão
<!-- quem é, canal, autorização e regras -->

## Marca
<!-- watermark, cartela final, crédito -->

## Regras dos cortes
- Ganchos honestos: só o que a tela ou a fala confirmam.
- Título e descrição limpos; sem links externos na descrição de Shorts.
- Chamada final com motivo concreto, variando a frase a cada Short.

## Idioma
- ${langLabel}
`;
  }
  return `# ${name} — Bíblia da série

Formato: ${f.icon} ${f.name} — ${f.aspect}.
Este texto é enviado automaticamente no contexto de cada conversa de episódio desta série.

## Premissa

## Elenco / elementos fixos
<!-- personagens, mascote, fontes de dados, masters aprovados -->

## Estilo
<!-- paleta, resolução, fontes, contorno, enquadramento -->

## Regras aprendidas
<!-- aprendizados de episódios anteriores -->

## Trilha e tom
<!-- identidade musical e dinâmica das cenas -->

## Idioma
- ${langLabel}
`;
}

export type StudioEpisodeStatus =
  | "roteiro"
  | "producao"
  | "revisao"
  | "agendado"
  | "publicado";

export type StudioPlatform = "youtube" | "instagram" | "tiktok";

export interface StudioChannel {
  id: string;
  name: string;
  handle?: string;
  language: string;
  color: string;
  rules?: string;
  scheduleHint?: string;
  accounts?: Partial<Record<StudioPlatform, string>>;
  createdAt: string;
  updatedAt: string;
}

export interface StudioAccount {
  id: string;
  platform: StudioPlatform;
  name: string;
  channelExternalId?: string;
  originName?: string;
  tokenExpired?: boolean;
  lastCheckedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudioCastItem {
  id: string;
  name: string;
  kind: "character" | "style";
  file: string;
  note?: string;
  createdAt: string;
}

export interface StudioSeries {
  id: string;
  channelId: string;
  name: string;
  description?: string;
  format: StudioFormatId;
  continuity: "avulso" | "continuo";
  folder: string;
  bible: string;
  cast: StudioCastItem[];
  defaultEdicaoAgent?: AgentId;
  defaultAssetsAgent?: AgentId;
  createdAt: string;
  updatedAt: string;
}

export interface StudioPublishMeta {
  title: string;
  description: string;
  tags: string[];
  platforms: StudioPlatform[];
  scheduledAt?: string;
  visibility?: "public" | "unlisted" | "private";
  videoFile?: string;
  thumbnailFile?: string;
  status: "rascunho" | "pronto" | "agendado" | "publicado";
  publishedUrl?: string;
}

export interface StudioPilotState {
  active: boolean;
  startedAt?: string;
  lastUpdatedAt?: string;
  orientation?: string;
  summary?: string;
  blocked?: boolean;
}

export interface StudioEpisode {
  id: string;
  channelId: string;
  seriesId: string;
  number: number;
  title: string;
  folder: string;
  status: StudioEpisodeStatus;
  stage: number;
  edicaoTaskId?: string;
  assetsTaskId?: string;
  activeRole: "edicao" | "assets";
  videoFile?: string;
  coverFile?: string;
  liveUrl?: string;
  notes?: string;
  pilot?: StudioPilotState;
  publish?: StudioPublishMeta;
  createdAt: string;
  updatedAt: string;
}

export interface StudioRadarItem {
  id: string;
  channelId?: string;
  seriesId?: string;
  title: string;
  url: string;
  source: "youtube" | "twitch" | "manual";
  channelName?: string;
  durationSec?: number;
  views?: number;
  score?: number;
  status: "novo" | "aprovado" | "adaptado" | "descartado";
  notes?: string;
  episodeId?: string;
  createdAt: string;
}

export interface StudioEpisodeFile {
  name: string;
  relPath: string;
  kind: "video" | "image" | "script" | "audio" | "other";
  size: number;
  mtimeMs: number;
}

export interface StudioState {
  workspaceRoot: string;
  channels: StudioChannel[];
  accounts: StudioAccount[];
  series: StudioSeries[];
  episodes: StudioEpisode[];
  radar: StudioRadarItem[];
  formats: StudioFormat[];
}
