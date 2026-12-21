import asyncio
import time

import pytest

from chat import ChatError
from test_chat import env  # noqa: F401  (fixture compartilhada: conta online + app)


def conv(cid=7, nao=0, ultima=None):
    return {"id": cid, "anuncioId": 55, "papel": "vendedor", "outro": {"id": 900, "nick": "Comprador", "online": True},
            "anuncio": {"id": 55, "tipo": "pokemon", "preco": 1500, "moeda": "orb", "qtd": 1, "estado": "aberto",
                        "ficha": {"nome": "Gengar", "level": 80, "apelido": "Boo", "shiny": True}},
            "ultima": ultima, "naoLidas": nao, "atualizadoEm": 1000}


def events(mgr):
    q = mgr.chat.subscribe()
    out = []
    return q, out


def drain(q):
    out = []
    while not q.empty():
        out.append(q.get_nowait())
    return out


def test_list_summary_and_snapshot(env):  # noqa: F811
    _, conn, _, mgr = env
    q = mgr.chat.subscribe()
    mgr.trade.handle_frame(conn, {"t": "comercio", "lista": [conv(7, 2)], "naoLidas": 2})
    ev = drain(q)[-1]
    assert ev["type"] == "trade.list" and ev["unread"] == 2
    c = ev["convs"][0]
    assert c["oferta"]["nome"] == "Gengar (Boo)" and c["oferta"]["nivel"] == 80 and c["oferta"]["moeda"] == "gemas"
    assert c["outro"]["nick"] == "Comprador" and c["papel"] == "vendedor"
    assert list(mgr.trade.snapshot().values())[0]["convs"][0]["id"] == 7


def test_incoming_message_counts_unread(env):  # noqa: F811
    _, conn, _, mgr = env
    mgr.trade.handle_frame(conn, {"t": "comercio", "lista": [conv(7)], "naoLidas": 0})
    q = mgr.chat.subscribe()
    mgr.trade.handle_frame(conn, {"t": "comercio", "nova": True, "msg": {"id": 1, "conversaId": 7, "deId": 900, "texto": "quanto?", "ts": 2000}})
    kinds = [e["type"] for e in drain(q)]
    assert kinds == ["trade.msg", "trade.list"]
    c = mgr.trade.snapshot()[f"acc{conn.acc.index}"]
    assert c["unread"] == 1 and c["convs"][0]["naoLidas"] == 1 and c["convs"][0]["ultima"]["minha"] is False


def test_thread_resets_unread_and_marks_mine(env):  # noqa: F811
    _, conn, _, mgr = env
    mgr.trade.handle_frame(conn, {"t": "comercio", "lista": [conv(7, 3)], "naoLidas": 3})
    q = mgr.chat.subscribe()
    full = conv(7)
    full["mensagens"] = [{"id": 1, "deId": 900, "texto": "oi", "ts": 1}, {"id": 2, "deId": 1, "texto": "fala", "ts": 2}]
    mgr.trade.handle_frame(conn, {"t": "comercio", "conversa": full})
    th = drain(q)[0]
    assert th["type"] == "trade.thread" and [m["mine"] for m in th["msgs"]] == [False, True] and th["unread"] == 0


def test_closed_listing_and_deleted_conversation_leave_the_list(env):  # noqa: F811
    _, conn, _, mgr = env
    mgr.trade.handle_frame(conn, {"t": "comercio", "lista": [conv(7, 1), conv(8, 0)], "naoLidas": 1})
    mgr.trade.handle_frame(conn, {"t": "comercio", "excluiu": [8]})
    assert [c["id"] for c in mgr.trade.snapshot()[f"acc{conn.acc.index}"]["convs"]] == [7]
    mgr.trade.handle_frame(conn, {"t": "comercio", "fechou": [55]})
    snap = mgr.trade.snapshot()[f"acc{conn.acc.index}"]
    assert snap["convs"] == [] and snap["unread"] == 0


def test_send_rules_and_frame(env):  # noqa: F811
    _, conn, _, mgr = env
    t = mgr.trade
    t.handle_frame(conn, {"t": "comercio", "lista": [conv(7)], "naoLidas": 0})
    with pytest.raises(ChatError) as e:
        t.check_send(conn, 99, "oi")
    assert e.value.code == "conversa"
    with pytest.raises(ChatError) as e:
        t.check_send(conn, 7, "veja discord.gg/abc")
    assert e.value.code == "link"
    asyncio.run(t.send(conn, 7, "  1500 gemas   fechado? "))
    assert conn.hunt._ws.sent[-1] == {"t": "comercio.enviar", "conversaId": 7, "texto": "1500 gemas fechado?"}
    with pytest.raises(ChatError) as e:
        t.check_send(conn, 7, "outra")
    assert e.value.code == "rate"
    assert t.check_send(conn, 7, "outra", now=time.monotonic() + 5.1) == "outra"


def test_routes(env):  # noqa: F811
    from test_chat import H
    c, conn, acc_id, mgr = env
    mgr.trade.handle_frame(conn, {"t": "comercio", "lista": [conv(7, 1)], "naoLidas": 1})
    assert c.post("/api/trade/send", json={"account": acc_id, "id": 7, "texto": "oi"}).status_code == 401
    assert c.post("/api/trade/open", json={"account": acc_id, "id": 7}, headers=H).json()["ok"]
    assert conn.hunt._ws.sent[-1] == {"t": "comercio.conversa", "conversaId": 7}
    assert c.post("/api/trade/read", json={"account": acc_id, "id": 7}, headers=H).json()["ok"]
    assert conn.hunt._ws.sent[-1] == {"t": "comercio.ler", "conversaId": 7}
    assert c.post("/api/trade/send", json={"account": acc_id, "id": 7, "texto": "oi"}, headers=H).json()["ok"]
    assert c.post("/api/trade/send", json={"account": acc_id, "id": 9, "texto": "oi"}, headers=H).status_code == 404
    assert c.post("/api/trade/delete", json={"account": acc_id, "id": 7}, headers=H).json()["ok"]
    assert mgr.trade.snapshot()[f"acc{conn.acc.index}"]["convs"] == []


def test_start_conversation_from_listing(env):  # noqa: F811
    from test_chat import H
    c, conn, acc_id, mgr = env
    r = c.post("/api/trade/start", json={"account": acc_id, "id": 321, "texto": " tem  desconto? "}, headers=H)
    assert r.json()["ok"]
    assert conn.hunt._ws.sent[-1] == {"t": "comercio.enviar", "anuncioId": 321, "texto": "tem desconto?"}
    assert c.post("/api/trade/start", json={"account": acc_id, "id": 321, "texto": "oi"}, headers=H).status_code == 429
    assert c.post("/api/trade/start", json={"account": acc_id, "id": 0, "texto": "oi"}, headers=H).status_code == 400
