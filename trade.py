"""Negociações privadas do Comércio: as conversas que o jogo abre quando alguém clica no "DM" de um anúncio do Market.

Cada conta tem as suas (como comprador ou como vendedor). O painel junta as de todas as contas numa aba do chat.

Protocolo (lido do cliente oficial, frame `t:"comercio"`):
- pedir:  `comercio.info` (lista), `comercio.conversa {conversaId}` (mensagens), `comercio.ler {conversaId}`,
          `comercio.enviar {conversaId, texto}`, `comercio.excluir {conversaId}`.
- chega:  `{t:"comercio", lista?, naoLidas?, conversa?, msg?, nova?, excluiu?, fechou?, anuncio?, recusa?}`.

Para o painel ficar leve, o servidor guarda só um resumo da lista por conta e manda eventos pequenos pelo mesmo
WebSocket do chat: `trade.list` (lista inteira de uma conta), `trade.msg` (uma mensagem nova), `trade.thread`
(mensagens de uma conversa aberta). As mensagens só são pedidas ao jogo quando alguém abre a conversa.
"""
from __future__ import annotations

import time
from typing import TYPE_CHECKING, Callable

from chat import _LINK, ChatError, _fmt, _s

if TYPE_CHECKING:
    from connection import AccountConnection

MAX_LEN = 500               # cliente oficial: maxLength do campo da conversa
SEND_GAP_S = 5.0            # cliente oficial: ESPERA_COMERCIO_MS
MIN_LEVEL = 10
THREAD_MAX = 150            # mensagens mostradas por conversa


def _offer(a: dict) -> dict:
    f = a.get("ficha") if isinstance(a.get("ficha"), dict) else {}
    tipo = a.get("tipo") if a.get("tipo") in ("pokemon", "item", "diamante") else "item"
    if tipo == "pokemon":
        nome = _s(f.get("nome"), 40)
        apelido = _s(f.get("apelido"), 24)
        if apelido:
            nome = f"{nome} ({apelido})"
    elif tipo == "diamante":
        nome = "Diamantes"
    elif f.get("caixaId"):
        nome = f"Caixa {_s(f.get('caixaTipo'), 20)} {_s(f.get('serie'), 8)}".strip()
    elif f.get("casaId"):
        nome = f"Casa {_s(f.get('casaId'), 8)}"
    else:
        nome = _s(f.get("nome") or a.get("nome"), 60)
    try:
        nivel = int(f.get("level")) if tipo == "pokemon" and f.get("level") is not None else None
    except (TypeError, ValueError):
        nivel = None
    try:
        qtd = max(1, int(a.get("qtd") or 1))
    except (TypeError, ValueError):
        qtd = 1
    return {"tipo": tipo, "nome": nome or "Anúncio", "nivel": nivel, "qtd": qtd, "preco": _fmt(a.get("preco")),
            "moeda": "gemas" if a.get("moeda") == "orb" else "gold",
            "aberto": (a.get("estado") or "aberto") == "aberto", "shiny": bool(f.get("shiny"))}


def _id(v) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def summarize(c: dict) -> dict | None:
    """Conversa do jogo -> resumo do painel (None = entrada inválida)."""
    cid = _id(c.get("id"))
    if not cid:
        return None
    a = c.get("anuncio") if isinstance(c.get("anuncio"), dict) else {}
    o = c.get("outro") if isinstance(c.get("outro"), dict) else {}
    u = c.get("ultima") if isinstance(c.get("ultima"), dict) else None
    return {
        "id": cid, "anuncioId": _id(c.get("anuncioId") or a.get("id")),
        "papel": "vendedor" if c.get("papel") == "vendedor" else "comprador",
        "outro": {"id": _id(o.get("id")), "nick": _s(o.get("nick"), 24), "online": bool(o.get("online"))},
        "oferta": _offer(a),
        "ultima": {"texto": _s(u.get("texto"), 160), "minha": bool(u.get("minha")), "ts": _id(u.get("ts"))} if u else None,
        "naoLidas": max(0, _id(c.get("naoLidas"))), "ts": _id(c.get("atualizadoEm") or (u or {}).get("ts")),
    }


class _Inbox:
    def __init__(self) -> None:
        self.convs: dict[int, dict] | None = None      # None = o jogo ainda não mandou a lista
        self.unread = 0
        self.asked = 0.0

    def sorted(self) -> list[dict]:
        return sorted((self.convs or {}).values(), key=lambda c: c["ts"], reverse=True)


class TradeHub:
    def __init__(self, publish: Callable[[dict], None]) -> None:
        self._publish = publish
        self._box: dict[int, _Inbox] = {}
        self._last_sent: dict[int, float] = {}
        self._last_text: dict[int, tuple[str, float]] = {}

    def _inbox(self, idx: int) -> _Inbox:
        return self._box.setdefault(idx, _Inbox())

    # ------------------------------------------------------------ leitura
    def snapshot(self) -> dict:
        """Estado inicial de quem abre o painel: `{acc3: {convs, unread}}` (só contas com lista conhecida)."""
        return {f"acc{i}": {"convs": b.sorted(), "unread": b.unread} for i, b in self._box.items() if b.convs is not None}

    def _emit_list(self, idx: int) -> None:
        b = self._inbox(idx)
        self._publish({"type": "trade.list", "account": f"acc{idx}", "convs": b.sorted(), "unread": b.unread})

    async def ask_list(self, conn: "AccountConnection", gap: float = 5.0) -> None:
        b = self._inbox(conn.acc.index)
        now = time.monotonic()
        if now - b.asked < gap:
            return
        b.asked = now
        await conn.send_frame({"t": "comercio.info"})

    async def on_online(self, conn: "AccountConnection") -> None:
        await self.ask_list(conn)

    def handle_frame(self, conn: "AccountConnection", m: dict) -> None:
        if m.get("t") != "comercio":
            return
        idx = conn.acc.index
        b = self._inbox(idx)
        changed = False
        if isinstance(m.get("lista"), list):
            b.convs = {s["id"]: s for s in (summarize(c) for c in m["lista"] if isinstance(c, dict)) if s}
            changed = True
        if m.get("naoLidas") is not None:
            b.unread = max(0, _id(m["naoLidas"]))
            changed = True
        if b.convs is not None:
            gone = {_id(x) for x in m.get("excluiu") or []}
            closed = {_id(x) for x in m.get("fechou") or []}                 # anúncios que saíram do Market
            if gone or closed:
                for cid in [k for k, c in b.convs.items() if k in gone or c["anuncioId"] in closed]:
                    b.unread = max(0, b.unread - b.convs.pop(cid)["naoLidas"])
                changed = True
            a = m.get("anuncio")
            if isinstance(a, dict):                                          # anúncio atualizado (vendido, preço...)
                for c in b.convs.values():
                    if c["anuncioId"] == _id(a.get("id")):
                        c["oferta"] = _offer(a)
                        changed = True
        conv = m.get("conversa")
        if isinstance(conv, dict):
            self._on_thread(idx, b, conv)
        if isinstance(m.get("msg"), dict):
            changed |= self._on_msg(conn, idx, b, m["msg"], bool(m.get("nova")))
        if isinstance(m.get("recusa"), dict):
            self._publish({"type": "trade.block", "account": f"acc{idx}", "outroId": _id(m["recusa"].get("outroId")),
                           "bloqueio": _s(m["recusa"].get("bloqueio"), 10)})
        if changed:
            self._emit_list(idx)

    def _on_thread(self, idx: int, b: _Inbox, conv: dict) -> None:
        s = summarize(conv)
        if not s:
            return
        outro = s["outro"]["id"]
        msgs = [{"id": _id(x.get("id")), "mine": _id(x.get("deId")) != outro, "texto": _s(x.get("texto"), 500), "ts": _id(x.get("ts"))}
                for x in (conv.get("mensagens") or []) if isinstance(x, dict)][-THREAD_MAX:]
        if b.convs is not None and s["id"] in b.convs:
            mine = b.convs[s["id"]]
            b.unread = max(0, b.unread - mine["naoLidas"])
            mine["naoLidas"] = 0
        self._publish({"type": "trade.thread", "account": f"acc{idx}", "id": s["id"], "msgs": msgs,
                       "bloqueio": _s(conv.get("bloqueio"), 10) or None, "unread": b.unread})

    def _on_msg(self, conn: "AccountConnection", idx: int, b: _Inbox, m: dict, nova: bool) -> bool:
        cid = _id(m.get("conversaId"))
        c = (b.convs or {}).get(cid)
        if c is None:                       # conversa que ainda não conhecemos: pede a lista de novo
            if b.convs is not None:
                import asyncio

                try:
                    asyncio.get_running_loop().create_task(self.ask_list(conn, 1.0))
                except RuntimeError:
                    pass
            return False
        mine = _id(m.get("deId")) != c["outro"]["id"]
        texto = _s(m.get("texto"), 500)
        ts = _id(m.get("ts")) or int(time.time() * 1000)
        c["ultima"] = {"texto": texto[:160], "minha": mine, "ts": ts}
        c["ts"] = ts
        if not mine:
            c["naoLidas"] += 1
            b.unread += 1
        self._publish({"type": "trade.msg", "account": f"acc{idx}", "id": cid,
                       "msg": {"id": _id(m.get("id")), "mine": mine, "texto": texto, "ts": ts}})
        return True

    # ------------------------------------------------------------ envio
    def _known(self, conn: "AccountConnection", cid: int) -> dict:
        c = (self._inbox(conn.acc.index).convs or {}).get(cid)
        if c is None:
            raise ChatError("conversa", "Essa negociação não existe mais.", 404)
        return c

    async def open(self, conn: "AccountConnection", cid: int) -> None:
        self._known(conn, cid)
        await conn.send_frame({"t": "comercio.conversa", "conversaId": cid})

    async def mark_read(self, conn: "AccountConnection", cid: int) -> None:
        b = self._inbox(conn.acc.index)
        c = self._known(conn, cid)
        if c["naoLidas"]:
            b.unread = max(0, b.unread - c["naoLidas"])
            c["naoLidas"] = 0
            self._emit_list(conn.acc.index)
        await conn.send_frame({"t": "comercio.ler", "conversaId": cid})

    async def delete(self, conn: "AccountConnection", cid: int) -> None:
        b = self._inbox(conn.acc.index)
        c = self._known(conn, cid)
        await conn.send_frame({"t": "comercio.excluir", "conversaId": cid})
        b.unread = max(0, b.unread - c["naoLidas"])
        del b.convs[cid]                    # type: ignore[index]
        self._emit_list(conn.acc.index)

    def check_send(self, conn: "AccountConnection", cid: int, texto: str, now: float | None = None) -> str:
        self._known(conn, cid)
        return self._validate(conn, texto, now)

    def _validate(self, conn: "AccountConnection", texto: str, now: float | None = None) -> str:
        now = time.monotonic() if now is None else now
        texto = " ".join(str(texto or "").split())
        if not texto:
            raise ChatError("empty", "Escreva uma mensagem.")
        if len(texto) > MAX_LEN:
            raise ChatError("long", f"Mensagem longa demais (máximo {MAX_LEN} caracteres).")
        if not conn.can_send:
            raise ChatError("offline", "Essa conta está offline.", 409)
        if int(conn.estado.get("level") or 0) < MIN_LEVEL:
            raise ChatError("level", f"A conta precisa de nível {MIN_LEVEL} para negociar.")
        if _LINK.search(texto):
            raise ChatError("link", "Links não são permitidos.")
        idx = conn.acc.index
        gap = now - self._last_sent.get(idx, -1e9)
        if gap < SEND_GAP_S:
            wait = SEND_GAP_S - gap
            raise ChatError("rate", f"Calma: aguarde {wait:.0f} s para enviar de novo.", 429, wait)
        last = self._last_text.get(idx)
        if last and last[0] == texto.lower() and now - last[1] < 30:
            raise ChatError("dup", "Você acabou de enviar essa mensagem.", 429)
        return texto

    async def send(self, conn: "AccountConnection", cid: int, texto: str) -> None:
        texto = self.check_send(conn, cid, texto)
        now = time.monotonic()
        self._last_sent[conn.acc.index] = now
        self._last_text[conn.acc.index] = (texto.lower(), now)
        await conn.send_frame({"t": "comercio.enviar", "conversaId": cid, "texto": texto})

    async def start(self, conn: "AccountConnection", listing_id: int, texto: str) -> None:
        """Primeira mensagem a quem anunciou: o jogo cria a conversa (ou continua a que já existe) a partir do anúncio."""
        if listing_id <= 0:
            raise ChatError("anuncio", "Anúncio inválido.")
        texto = self._validate(conn, texto)
        now = time.monotonic()
        self._last_sent[conn.acc.index] = now
        self._last_text[conn.acc.index] = (texto.lower(), now)
        await conn.send_frame({"t": "comercio.enviar", "anuncioId": listing_id, "texto": texto})
