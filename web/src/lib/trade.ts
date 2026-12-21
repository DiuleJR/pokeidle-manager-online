import { useSyncExternalStore } from "react";
import { call } from "./admin";

/**
 * Negociações privadas do Comércio (as DMs que o jogo abre a partir de um anúncio do Market).
 * Chegam pelo mesmo WebSocket do chat (`trade.*`): a lista vem pronta por conta; as mensagens de uma conversa
 * só são pedidas quando ela é aberta, e só a conversa aberta fica na memória.
 */

export interface TradeOffer {
  tipo: "pokemon" | "item" | "diamante";
  nome: string;
  nivel: number | null;
  qtd: number;
  preco: string;
  moeda: "gold" | "gemas";
  aberto: boolean;
  shiny: boolean;
}
export interface TradeConv {
  id: number;
  anuncioId: number;
  /** "comprador" = você chamou o vendedor (Minhas Ofertas); "vendedor" = chamaram você (Meus Produtos). */
  papel: "comprador" | "vendedor";
  outro: { id: number; nick: string; online: boolean };
  oferta: TradeOffer;
  ultima: { texto: string; minha: boolean; ts: number } | null;
  naoLidas: number;
  ts: number;
}
export interface TradeMsg {
  id: number;
  mine: boolean;
  texto: string;
  ts: number;
}
export interface TradeThread {
  /** null = ainda carregando. */
  msgs: TradeMsg[] | null;
  bloqueio: string | null;
}
/** Conversa com a conta dona dela: o mesmo anúncio pode render uma conversa em cada conta. */
export interface TradeItem extends TradeConv {
  account: string;
  key: string;
}

interface TradeState {
  accounts: Record<string, { convs: TradeConv[]; unread: number }>;
  threads: Record<string, TradeThread>;
}

const MAX_THREAD = 150;
export const TRADE_MAX_LEN = 500;
export const TRADE_GAP_MS = 5000;

let state: TradeState = { accounts: {}, threads: {} };
const listeners = new Set<() => void>();
const emit = (next: Partial<TradeState>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

export const tradeKey = (account: string, id: number) => `${account}:${id}`;
const accNum = (account: string) => Number(account.replace(/\D/g, ""));

export const tradeUnreadTotal = () => Object.values(state.accounts).reduce((n, a) => n + a.unread, 0);

type TradeEvent = { type: string; [k: string]: unknown };

/** Chamado pelo chat para cada evento `trade.*` (e para o `init`, com `trade.init`). */
export function handleTrade(ev: TradeEvent) {
  if (ev.type === "trade.init") {
    emit({ accounts: (ev.trade as TradeState["accounts"]) ?? {} });
  } else if (ev.type === "trade.list") {
    const account = String(ev.account);
    const convs = ev.convs as TradeConv[];
    // Conversa que sumiu da lista (excluída, anúncio vendido): solta a memória dela.
    const live = new Set(convs.map((c) => tradeKey(account, c.id)));
    const threads = { ...state.threads };
    for (const k of Object.keys(threads)) if (k.startsWith(`${account}:`) && !live.has(k)) delete threads[k];
    emit({ accounts: { ...state.accounts, [account]: { convs, unread: Number(ev.unread) || 0 } }, threads });
  } else if (ev.type === "trade.thread") {
    const k = tradeKey(String(ev.account), Number(ev.id));
    emit({ threads: { ...state.threads, [k]: { msgs: ev.msgs as TradeMsg[], bloqueio: (ev.bloqueio as string | null) ?? null } } });
  } else if (ev.type === "trade.msg") {
    const k = tradeKey(String(ev.account), Number(ev.id));
    const t = state.threads[k];
    const m = ev.msg as TradeMsg;
    if (t?.msgs && !t.msgs.some((x) => x.id === m.id)) {
      emit({ threads: { ...state.threads, [k]: { ...t, msgs: [...t.msgs, m].slice(-MAX_THREAD) } } });
    }
  } else if (ev.type === "trade.block") {
    const account = String(ev.account);
    const outro = Number(ev.outroId);
    const threads = { ...state.threads };
    for (const c of state.accounts[account]?.convs ?? []) {
      const k = tradeKey(account, c.id);
      if (c.outro.id === outro && threads[k]) threads[k] = { ...threads[k], bloqueio: String(ev.bloqueio) || "eu" };
    }
    emit({ threads });
  }
}

const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export const useTrade = (): TradeState => useSyncExternalStore(subscribe, () => state);

/** Todas as conversas de todas as contas, a mais recente primeiro. */
export function allConvs(s: TradeState): TradeItem[] {
  const out: TradeItem[] = [];
  for (const [account, a] of Object.entries(s.accounts)) for (const c of a.convs) out.push({ ...c, account, key: tradeKey(account, c.id) });
  return out.sort((a, b) => b.ts - a.ts);
}

// ------------------------------------------------------------ ações

export class TradeError extends Error {
  constructor(
    message: string,
    public code: string,
    public wait: number,
  ) {
    super(message);
  }
}

async function act(path: string, account: string, id: number, texto?: string) {
  try {
    await call("POST", `/api/trade/${path}`, { account: accNum(account), id, ...(texto !== undefined ? { texto } : {}) });
  } catch (e) {
    const err = e as Error & { body?: { code?: string; wait?: number } };
    throw new TradeError(err.message || "Não foi possível concluir.", err.body?.code ?? "", err.body?.wait ?? 0);
  }
}

/** Pede as mensagens ao jogo; chegam como `trade.thread`. */
export function openThread(account: string, id: number) {
  const k = tradeKey(account, id);
  if (!state.threads[k]) emit({ threads: { ...state.threads, [k]: { msgs: null, bloqueio: null } } });
  return act("open", account, id);
}

/** Solta a memória da conversa quando ela é fechada (o jogo guarda tudo; ao reabrir, vem de novo). */
export function closeThread(account: string, id: number) {
  const k = tradeKey(account, id);
  if (!state.threads[k]) return;
  const threads = { ...state.threads };
  delete threads[k];
  emit({ threads });
}

/** Primeira mensagem a quem anunciou: o jogo cria a conversa; ela aparece na aba Negócios. */
export const startTrade = (account: string, listingId: number, texto: string) => act("start", account, listingId, texto);
export const readThread = (account: string, id: number) => act("read", account, id);
export const sendTrade = (account: string, id: number, texto: string) => act("send", account, id, texto);
export const deleteTrade = (account: string, id: number) => act("delete", account, id);
