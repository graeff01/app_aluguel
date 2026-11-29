"use client";
/* eslint-disable @next/next/no-img-element */
import { useEffect, useState } from "react";
import { cx } from "@/components/ui";

const SHOW = 8;
const extOf = (mime: string) => (mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg");

/**
 * Fotos do anúncio para o vídeo/post: vêm marcadas as 5 melhores (bestPhotos); marque/desmarque e "Enviar" abre o compartilhar
 * do celular — dá para mandar direto para o app do Claude (ou outro), copiar ou salvar nas fotos. Sem .zip.
 * O celular só abre o compartilhar logo depois de um toque: por isso as fotos são preparadas antes (1º toque) e
 * enviadas no 2º toque. Onde não há compartilhar (computador), fica o .zip.
 */
export function PhotoShare({ postId, code, photos, best }: { postId: string; code: string; photos: string[]; /** sugestão: capa + as melhores de cada trecho */ best: string[] }) {
  const [picked, setPicked] = useState<string[]>(best);
  const [files, setFiles] = useState<Map<string, File> | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [more, setMore] = useState(false);
  // só no navegador (no servidor não existe): sem isso a página renderiza diferente e o React reclama
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator.canShare === "function"), []);
  const chosen = photos.filter((id) => picked.includes(id));
  const ready = !!files && chosen.every((id) => files.has(id));

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  async function prepare() {
    setMsg(null);
    const got = new Map(files ?? []);
    let done = 0;
    setProgress(0);
    try {
      for (const id of chosen) {
        if (!got.has(id)) {
          const r = await fetch(`/api/marketing/fotos/${id}`);
          if (!r.ok) throw new Error("foto");
          const blob = await r.blob();
          got.set(id, new File([blob], `imovel-${code}-${photos.indexOf(id) + 1}.${extOf(blob.type)}`, { type: blob.type || "image/jpeg" }));
        }
        setProgress(++done);
      }
      setFiles(got);
    } catch {
      setMsg({ ok: false, text: "Não consegui preparar as fotos. Confira a internet e tente de novo." });
    } finally {
      setProgress(null);
    }
  }

  async function share() {
    if (!files) return;
    const list = chosen.map((id) => files.get(id)!).filter(Boolean);
    if (!navigator.canShare?.({ files: list })) {
      setMsg({ ok: false, text: "Este navegador não envia várias fotos de uma vez: use “Baixar .zip”." });
      return;
    }
    try {
      await navigator.share({ files: list, title: `Imóvel ${code}` });
      setMsg({ ok: true, text: `${list.length} foto${list.length > 1 ? "s" : ""} enviada${list.length > 1 ? "s" : ""}.` });
    } catch (e) {
      // fechou o compartilhar sem escolher: não é erro
      if ((e as { name?: string }).name !== "AbortError") setMsg({ ok: false, text: "Não deu para abrir o compartilhar. Tente de novo." });
    }
  }

  const thumb = (id: string, i: number) => {
    const on = picked.includes(id);
    return (
      <li key={id}>
        <button type="button" onClick={() => toggle(id)} aria-pressed={on} aria-label={`Foto ${i + 1}: ${on ? "marcada" : "desmarcada"}`} className={cx("press relative block w-full overflow-hidden rounded-xl bg-tint", !on && "opacity-40")}>
          <img src={`/api/marketing/fotos/${id}`} alt="" loading="lazy" className="aspect-square w-full object-cover" />
          <span aria-hidden className={cx("absolute top-1 right-1 grid size-5 place-items-center rounded-full text-[11px] font-bold", on ? "bg-accent text-white" : "border border-white/80 bg-black/30")}>
            {on ? "✓" : ""}
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] font-semibold">
          Fotos do anúncio <span className="num font-normal text-ink-3">({chosen.length} de {photos.length} marcadas)</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {canShare &&
            (ready ? (
              <button type="button" onClick={share} disabled={!chosen.length} className="press inline-flex min-h-10 items-center rounded-full bg-primary px-4 text-[13px] font-semibold text-on-primary disabled:opacity-40">
                Enviar {chosen.length} foto{chosen.length === 1 ? "" : "s"}
              </button>
            ) : (
              <button type="button" onClick={prepare} disabled={progress !== null || !chosen.length} className="press inline-flex min-h-10 items-center rounded-full bg-primary px-4 text-[13px] font-semibold text-on-primary disabled:opacity-60">
                {progress !== null ? `Preparando ${progress}/${chosen.length}…` : `Preparar ${chosen.length} foto${chosen.length === 1 ? "" : "s"}`}
              </button>
            ))}
          <a href={`/api/marketing/locacoes/${postId}/fotos`} download className={cx("press inline-flex min-h-10 items-center rounded-full px-3.5 text-[13px] font-semibold", canShare ? "text-ink-2 underline underline-offset-2" : "bg-primary text-on-primary")}>
            Baixar .zip
          </a>
        </div>
      </div>
      <ul className="grid grid-cols-4 gap-1.5">{photos.slice(0, more ? photos.length : SHOW).map(thumb)}</ul>
      {photos.length > SHOW && (
        <button type="button" onClick={() => setMore((m) => !m)} className="py-1.5 text-[13px] font-semibold text-ink-2">
          {more ? "Mostrar menos" : `Ver mais ${photos.length - SHOW} fotos`}
        </button>
      )}
      <div className="mt-1 flex flex-wrap gap-x-3 text-[12px]">
        <button type="button" onClick={() => setPicked(best)} className="font-semibold text-ink-2 underline underline-offset-2">
          Só as {best.length} melhores
        </button>
        <button type="button" onClick={() => setPicked(photos)} className="font-semibold text-ink-2 underline underline-offset-2">
          Marcar todas
        </button>
        <button type="button" onClick={() => setPicked([])} className="font-semibold text-ink-2 underline underline-offset-2">
          Desmarcar todas
        </button>
      </div>
      {chosen.length > 20 && <p className="mt-1.5 text-[13px] font-semibold text-warn">O chat do Claude aceita até 20 fotos por mensagem: desmarque algumas ou envie em duas vezes.</p>}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={cx("mt-1.5 text-[13px] font-semibold", msg.ok ? "text-good" : "text-bad")}>
          {msg.text}
        </p>
      )}
      <p className="mt-1.5 text-[12px] text-ink-3">
        {canShare ? "Já vêm marcadas as melhores (a capa e uma de cada parte do anúncio); toque numa foto para marcar ou desmarcar. “Enviar” abre o compartilhar do celular: escolha o app do Claude (as fotos vão anexadas), “Copiar” ou “Salvar imagens”." : "Toque numa foto para marcar ou desmarcar. No computador, use “Baixar .zip”."}
      </p>
    </div>
  );
}
