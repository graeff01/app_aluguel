/**
 * As melhores fotos do anúncio para o vídeo/post (sem IA): a capa (1ª do anúncio, a escolhida pela imobiliária) e,
 * das outras, uma de cada trecho do anúncio (costuma seguir sala → cozinha → quartos → banheiro → área) — a de
 * arquivo maior, que tende a ser a mais nítida/iluminada (planta baixa e foto escura pesam menos).
 */
export function bestPhotos(photos: { id: string; position: number; size: number }[], count = 5): string[] {
  const list = [...photos].sort((a, b) => a.position - b.position);
  if (list.length <= count) return list.map((p) => p.id);
  const [cover, ...rest] = list;
  const parts = count - 1;
  const picked = [cover.id];
  for (let i = 0; i < parts; i++) {
    const slice = rest.slice(Math.floor((i * rest.length) / parts), Math.floor(((i + 1) * rest.length) / parts));
    const top = slice.reduce((a, b) => (b.size > a.size ? b : a), slice[0]);
    if (top) picked.push(top.id);
  }
  return picked;
}
