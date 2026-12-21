import { MessageCircle } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Modal, Notice } from "@/components/SettingsView";
import { useAccountIds, useAccountsMap } from "@/lib/telemetry";
import { TRADE_MAX_LEN, startTrade, type TradeError } from "@/lib/trade";

const MIN_LEVEL = 10; // igual ao jogo: abaixo disso a conta não negocia

/** Chama quem anunciou: a primeira mensagem abre a conversa, que segue na aba Negócios do chat. */
export function DmDialog({ listingId, seller, name, onClose }: { listingId: number; seller: string; name: string; onClose: () => void }) {
  const ids = useAccountIds();
  const map = useAccountsMap();
  // Só contas online, com o nível mínimo, e que não sejam a própria dona do anúncio.
  const accs = useMemo(
    () =>
      ids
        .map((i) => map[i])
        .filter((a) => a && a.status === "online" && (a.level ?? 0) >= MIN_LEVEL && a.nick.toLowerCase() !== seller.toLowerCase()),
    [ids, map, seller],
  );
  const [chosen, setChosen] = useState<string>("");
  const acc = accs.find((a) => a.id === chosen) ?? accs[0];
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!acc || !text.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await startTrade(acc.id, listingId, text.trim());
      setSent(true);
    } catch (err) {
      setError((err as TradeError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Falar com ${seller}`} onClose={onClose}>
      {sent ? (
        <>
          <Notice tone="ok">Mensagem enviada. A conversa fica na aba Negócios do chat.</Notice>
          <div className="flex justify-end">
            <button className="btn" onClick={onClose}>
              Fechar
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <p className="text-sm text-mute">
            Sobre: <b className="text-fg">{name}</b>
          </p>
          {accs.length === 0 ? (
            <Notice tone="warn">Nenhuma conta online com nível {MIN_LEVEL}+ (e que não seja a do vendedor) para negociar.</Notice>
          ) : (
            <>
              <label className="block space-y-1.5">
                <span className="label block">Conta que fala</span>
                <select className="field w-full" value={acc?.id} onChange={(e) => setChosen(e.target.value)}>
                  {accs.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.nick} · nv {a.level}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1.5">
                <span className="label block">Mensagem</span>
                <textarea
                  className="field w-full !text-[16px] sm:!text-sm"
                  rows={3}
                  maxLength={TRADE_MAX_LEN}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Ex.: Oi! Aceita uma oferta menor?"
                  autoFocus
                />
              </label>
              <p className="text-xs text-mute">Links não são permitidos e há um intervalo de 5 s entre mensagens, como no jogo.</p>
            </>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Cancelar
            </button>
            <button type="submit" className="btn" data-active="true" disabled={busy || !acc || !text.trim()}>
              <MessageCircle className="size-4" aria-hidden /> {busy ? "Enviando…" : "Enviar"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
