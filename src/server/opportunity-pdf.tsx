import { Document, renderToBuffer } from "@react-pdf/renderer";
import { ensureFonts, PdfFrame, Table } from "./pdf-kit";
import { fmt } from "@/lib/time";

/** PDF da lista do Andamento (as mesmas colunas do Excel, sem a última movimentação e as visitas). */
export async function renderOpportunityPdf(x: { title: string; subtitle: string; rows: string[][] }) {
  ensureFonts();
  const rows = x.rows.map((r) => [r[0], r[1], r[2], r[3], r[4] ? `${r[4]} d` : "—", r[6], r[8] || "—"]);
  return renderToBuffer(
    <Document title={x.title}>
      <PdfFrame title={x.title} subtitle={`${x.subtitle} · ${rows.length} negócio${rows.length === 1 ? "" : "s"}`} footer={`Gerado em ${fmt.dateTime(new Date())} · Visitas Locação`}>
        <Table head={["Cliente", "Imóvel", "Responsável", "Situação", "Parado", "1ª visita", "Contrato"]} rows={rows} widths={[24, 10, 17, 19, 9, 11, 10]} textCols={4} />
      </PdfFrame>
    </Document>,
  );
}
