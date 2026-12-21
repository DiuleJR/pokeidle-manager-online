import { ArrowLeft, ExternalLink, Loader2, Send, Trash2 } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSheet } from "@/lib/sheet";
import { useAccountsMap } from "@/lib/telemetry";
import {
  TRADE_GAP_MS,
  TRADE_MAX_LEN,
  TradeError,
  allConvs,
  closeThread,
  deleteTrade,
  openThread,
  readThread,
  sendTrade,
  useTrade,
  type TradeItem,
  type TradeOffer,
} from "@/lib/trade";

type Filter = "todas" | "comprador" | "vendedor";
const FILTERS: { id: Filter; label: string; hint: string }[] = [
  { id: "todas", label: "Todas", hint: "Todas as negociações" },
  { id: "comprador", label: "Ofertas", hint: "Anúncios de outros jogadores que você chamou" },
  { id: "vendedor", label: "Produtos", hint: "Jogadores que chamaram você por um anúncio seu" },
];

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
/** Hora se for hoje; dia/mês nos outros casos. */
function when(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return sameDay(d, new Date())
    ? d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

const offerTitle = (o: TradeOffer) => `${o.qtd > 1 ? `${o.qtd}x ` : ""}${o.nome}${o.nivel != null ? ` · Nv ${o.nivel}` : ""}`;

function Price({ o }: { o: TradeOffer }) {
  return (
    <span className={`tnum font-bold ${o.moeda === "gemas" ? "text-poke-blue" : "text-poke-gold"}`}>
      {o.preco} {o.moeda === "gemas" ? "Gemas" : "Gold"}
    </span>
  );
}

function Badge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span className="tnum min-w-5 rounded-full bg-poke-gold px-1.5 text-center text-[11px] font-extrabold leading-5 text-void" aria-label={`${n} mensagens novas`}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

const Row = memo(function Row({ c, showAccount, accountNick, onOpen }: { c: TradeItem; showAccount: boolean; accountNick: string; onOpen: (c: TradeItem) => void }) {
  const o = c.oferta;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(c)}
        className="flex w-full min-w-0 items-start gap-2.5 rounded-xl border border-line bg-tile px-2.5 py-2 text-left transition-colors hover:border-edge/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-poke-gold"
      >
        <span className={`mt-1.5 size-2 shrink-0 rounded-full ${c.outro.online ? "bg-poke-green" : "bg-mute/40"}`} role="img" aria-label={c.outro.online ? "online" : "offline"} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className={`truncate text-sm font-bold ${c.naoLidas ? "text-fg" : "text-fg/90"}`}>{c.outro.nick}</span>
            <span className="shrink-0 rounded border border-line px-1 text-[10px] font-semibold uppercase tracking-wide text-mute">
              {c.papel === "comprador" ? "Oferta" : "Produto"}
            </span>
            <time className="tnum ml-auto shrink-0 text-[11px] text-mute">{when(c.ultima?.ts || c.ts)}</time>
          </span>
          <span className="block truncate text-xs text-mute">
            {o.shiny && <span aria-label="shiny">✨ </span>}
            {offerTitle(o)} · <Price o={o} />
          </span>
          <span className="flex items-center gap-2">
            <span className={`min-w-0 flex-1 truncate text-xs ${c.naoLidas ? "font-semibold text-fg" : "text-mute"}`}>
              {c.ultima ? `${c.ultima.minha ? "Você: " : ""}${c.ultima.texto}` : "Sem mensagens ainda"}
            </span>
            <Badge n={c.naoLidas} />
          </span>
          {showAccount && <span className="block truncate text-[11px] text-mute/70">via {accountNick}</span>}
        </span>
      </button>
    </li>
  );
});

function Thread({ conv, accountNick, active, onBack }: { conv: TradeItem; accountNick: string; active: boolean; onBack: () => void }) {
  const trade = useTrade();
  const openSheet = useSheet();
  const thread = trade.threads[conv.key];
  const msgs = thread?.msgs ?? null;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [confirmDel, setConfirmDel] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Abre a conversa (pede as mensagens ao jogo) e solta a memória ao sair.
  useEffect(() => {
    void openThread(conv.account, conv.id).catch((e: TradeError) => setError(e.message));
    return () => closeThread(conv.account, conv.id);
  }, [conv.account, conv.id]);

  // Mensagem do outro chegando com a conversa à vista: já conta como lida.
  useEffect(() => {
    if (active && conv.naoLidas > 0 && msgs) void readThread(conv.account, conv.id).catch(() => undefined);
  }, [active, conv.naoLidas, conv.account, conv.id, msgs]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
  }, [msgs]);

  useEffect(() => {
    if (until <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [until]);
  const wait = Math.max(0, Math.ceil((until - now) / 1000));

  useEffect(() => {
    if (!confirmDel) return;
    const t = setTimeout(() => setConfirmDel(false), 3500);
    return () => clearTimeout(t);
  }, [confirmDel]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy || wait > 0) return;
    setBusy(true);
    setError("");
    try {
      await sendTrade(conv.account, conv.id, body);
      setText("");
      stick.current = true;
      setUntil(Date.now() + TRADE_GAP_MS);
      setNow(Date.now());
    } catch (err) {
      const e2 = err as TradeError;
      setError(e2.message);
      if (e2.code === "rate" && e2.wait) {
        setUntil(Date.now() + e2.wait * 1000);
        setNow(Date.now());
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirmDel) return setConfirmDel(true);
    try {
      await deleteTrade(conv.account, conv.id);
      onBack();
    } catch (err) {
      setError((err as Error).message);
      setConfirmDel(false);
    }
  };

  const blocked = !!thread?.bloqueio;
  const o = conv.oferta;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b border-line px-2 py-1.5">
        <button type="button" onClick={onBack} className="btn !px-2" aria-label="Voltar para as negociações">
          <ArrowLeft className="size-4" aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 truncate text-sm font-bold">
            <span className={`size-2 shrink-0 rounded-full ${conv.outro.online ? "bg-poke-green" : "bg-mute/40"}`} aria-hidden />
            <span className="truncate">{conv.outro.nick}</span>
          </p>
          <p className="truncate text-xs text-mute">
            {offerTitle(o)} · <Price o={o} />
            {!o.aberto && <span className="text-poke-red"> · encerrado</span>}
          </p>
        </div>
        {o.aberto && conv.anuncioId > 0 && (
          <button type="button" className="btn !px-2" aria-label="Ver o anúncio" title="Ver o anúncio" onClick={(e) => openSheet({ kind: "listing", id: conv.anuncioId }, e.currentTarget)}>
            <ExternalLink className="size-4" aria-hidden />
          </button>
        )}
        <button
          type="button"
          onClick={() => void remove()}
          className={`btn !px-2 ${confirmDel ? "!border-poke-red !text-poke-red" : ""}`}
          aria-label={confirmDel ? "Confirmar: excluir a negociação" : "Excluir a negociação"}
          title={confirmDel ? "Toque de novo para excluir" : "Excluir"}
        >
          <Trash2 className="size-4" aria-hidden />
          {confirmDel && <span className="text-xs">Excluir?</span>}
        </button>
      </div>

      <div
        ref={scroller}
        onScroll={() => {
          const el = scroller.current;
          if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className="selectable min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain px-2.5 py-2"
        tabIndex={0}
        aria-label={`Mensagens com ${conv.outro.nick}`}
      >
        {msgs === null ? (
          <p className="flex items-center justify-center gap-2 py-8 text-sm text-mute">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> Carregando…
          </p>
        ) : msgs.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-mute">
            {conv.papel === "comprador" ? "Diga o que você quer combinar sobre este anúncio." : "O comprador ainda não escreveu nada."}
          </p>
        ) : (
          msgs.map((m) => (
            <div key={m.id} className={`flex flex-col ${m.mine ? "items-end" : "items-start"}`}>
              <div className={`max-w-[88%] break-words rounded-2xl border px-3 py-1.5 text-sm ${m.mine ? "rounded-br-md border-edge/70 bg-[#3a2a12]" : "rounded-bl-md border-line bg-tile"}`}>{m.texto}</div>
              <time className="tnum px-1 text-[10px] text-mute/80">{when(m.ts)}</time>
            </div>
          ))
        )}
      </div>

      <form onSubmit={submit} className="space-y-1.5 border-t border-line p-2" aria-label="Enviar mensagem na negociação">
        {blocked ? (
          <p className="rounded-lg border border-line bg-tile px-3 py-2 text-center text-xs text-mute">
            {thread?.bloqueio === "eu" ? "Você bloqueou este jogador no jogo." : "Este jogador bloqueou você: não dá para enviar mensagens."}
          </p>
        ) : (
          <div className="flex items-center gap-2">
            <input
              className="field min-w-0 flex-1 !text-[16px] sm:!text-sm"
              value={text}
              maxLength={TRADE_MAX_LEN}
              onChange={(e) => setText(e.target.value)}
              placeholder={`Falar com ${conv.outro.nick}…`}
              autoComplete="off"
              enterKeyHint="send"
              aria-label="Mensagem"
            />
            <button type="submit" className="btn !px-3" disabled={!text.trim() || busy || wait > 0} aria-label={wait > 0 ? `Aguarde ${wait} segundos` : "Enviar"}>
              {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : wait > 0 ? <span className="tnum w-4 text-center">{wait}</span> : <Send className="size-4" aria-hidden />}
            </button>
          </div>
        )}
        <div className="flex min-h-4 items-center justify-between gap-2 text-[11px]">
          <span role="alert" className="min-w-0 truncate text-poke-red">
            {error}
          </span>
          <span className="shrink-0 text-mute/70">como {accountNick}</span>
        </div>
      </form>
    </div>
  );
}

/** Aba "Negócios" do chat: as conversas privadas do Comércio de todas as contas, e a conversa aberta. */
export function TradePanel({ active }: { active: boolean }) {
  const trade = useTrade();
  const accounts = useAccountsMap();
  const [filter, setFilter] = useState<Filter>("todas");
  const [sel, setSel] = useState<string | null>(null);

  const all = useMemo(() => allConvs(trade), [trade]);
  const multi = Object.keys(trade.accounts).length > 1;
  const shown = useMemo(() => (filter === "todas" ? all : all.filter((c) => c.papel === filter)), [all, filter]);
  const unread = useMemo(() => {
    const u = { comprador: 0, vendedor: 0, todas: 0 };
    for (const c of all) {
      u[c.papel] += c.naoLidas;
      u.todas += c.naoLidas;
    }
    return u;
  }, [all]);

  const nick = useCallback((account: string) => accounts[account]?.nick ?? account, [accounts]);
  const open = useCallback((c: TradeItem) => setSel(c.key), []);
  const current = sel ? all.find((c) => c.key === sel) : undefined;
  // A conversa aberta saiu da lista (excluída, anúncio vendido): volta para a lista.
  useEffect(() => {
    if (sel && !current && Object.keys(trade.accounts).length > 0) setSel(null);
  }, [sel, current, trade.accounts]);

  if (current) {
    return <Thread key={current.key} conv={current} accountNick={nick(current.account)} active={active} onBack={() => setSel(null)} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" aria-label="Tipo de negociação" className="flex gap-1 border-b border-line px-2 py-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            role="tab"
            aria-selected={filter === f.id}
            title={f.hint}
            onClick={() => setFilter(f.id)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-semibold transition-colors ${
              filter === f.id ? "border-edge bg-[#3a2a12] text-poke-gold" : "border-line bg-tile text-mute hover:text-fg"
            }`}
          >
            {f.label}
            <Badge n={unread[f.id]} />
          </button>
        ))}
      </div>
      <div className="cm-list selectable min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
        {shown.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-mute">
            {all.length === 0
              ? "Nenhuma negociação ainda. Quando alguém chamar você por um anúncio — ou você chamar um vendedor no Market —, a conversa aparece aqui."
              : "Nada nesta lista."}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {shown.map((c) => (
              <Row key={c.key} c={c} showAccount={multi} accountNick={nick(c.account)} onOpen={open} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
