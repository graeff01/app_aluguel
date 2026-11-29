import { describe, expect, it } from "vitest";
import { bestPhotos } from "@/lib/best-photos";

describe("melhores fotos do anúncio", () => {
  it("capa + a maior de cada trecho, na ordem do anúncio", () => {
    // 21 fotos: capa + 20 em 4 trechos de 5; em cada trecho a maior é a 3ª
    const photos = Array.from({ length: 21 }, (_, i) => ({ id: `f${i}`, position: i, size: i === 0 ? 10 : ((i - 1) % 5) === 2 ? 900 : 100 + i }));
    expect(bestPhotos(photos)).toEqual(["f0", "f3", "f8", "f13", "f18"]);
  });
  it("poucas fotos: todas", () => {
    expect(bestPhotos([{ id: "b", position: 1, size: 1 }, { id: "a", position: 0, size: 1 }])).toEqual(["a", "b"]);
    expect(bestPhotos([])).toEqual([]);
  });
});
