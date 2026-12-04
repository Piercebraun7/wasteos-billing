import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import type { OpenInvoice } from "../billing/open-invoices";
import { formatDate } from "../format";
import { formatCents } from "../money";
import { LOGO_ASPECT, LOGO_WHITE_PNG, STAR_TOMATO_PNG } from "./brand-assets";
import { MIDNIGHT, s } from "./invoice-pdf";

export type StatementDocument = {
  propertyName: string; clientName: string; addressLines: string[];
  date: string; invoices: OpenInvoice[];
  company: { name: string; remittanceAddress: string; notice?: string | null; phone: string | null; email: string | null };
};

/** Everything a property still has open: each invoice with its number, dates, lines, what was received and what remains. */
export function StatementPdf({ doc }: { doc: StatementDocument }) {
  const total = doc.invoices.reduce((sum, i) => sum + i.openCents, 0);
  return (
    <Document title={`Kaizen Waste Statement, ${doc.propertyName}`} author={doc.company.name}>
      <Page size="LETTER" style={s.page}>
        <View style={s.band} fixed>
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src={STAR_TOMATO_PNG} style={s.star} />
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src={LOGO_WHITE_PNG} style={{ width: 132, height: 132 / LOGO_ASPECT }} />
          <View style={{ alignItems: "flex-end" }}>
            <Text style={s.kicker}>Statement</Text>
            <Text style={s.bandNumber}>Open Invoices</Text>
          </View>
        </View>
        <View style={s.metaStrip}>
          <View style={{ flexGrow: 1.6, flexBasis: 0 }}>
            <Text style={s.label}>Account</Text>
            <Text style={[s.strong, { fontSize: 10.5 }]}>{doc.propertyName}</Text>
          </View>
          <View style={{ flexGrow: 1, flexBasis: 0 }}>
            <Text style={s.label}>Statement date</Text>
            <Text style={[s.strong, { fontSize: 10.5 }]}>{formatDate(doc.date)}</Text>
          </View>
          <View style={{ flexGrow: 1, flexBasis: 0 }}>
            <Text style={s.label}>Open invoices</Text>
            <Text style={[s.strong, { fontSize: 10.5 }]}>{doc.invoices.length}</Text>
          </View>
        </View>

        <View style={s.body}>
          <View style={{ flexDirection: "row", marginTop: 12 }}>
            <View style={{ flex: 1.4, paddingRight: 16 }}>
              <Text style={s.label}>Bill to</Text>
              <Text style={[s.strong, { fontSize: 11.5 }]}>{doc.propertyName}</Text>
              <Text>{doc.clientName}</Text>
              {doc.addressLines.length > 0 && <Text style={s.mute}>{doc.addressLines.join(", ")}</Text>}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.label}>From</Text>
              <Text style={[s.strong, { fontSize: 11.5 }]}>{doc.company.name}</Text>
              <Text style={s.mute}>{doc.company.remittanceAddress}</Text>
              {doc.company.phone && <Text style={s.mute}>{doc.company.phone}</Text>}
              {doc.company.email && <Text style={s.mute}>{doc.company.email}</Text>}
            </View>
          </View>

          {doc.invoices.map((inv) => (
            <View key={inv.id} style={{ marginTop: 14 }} wrap={false}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" }}>
                <Text style={s.h2}>Invoice {inv.invoice_number}</Text>
                <Text style={s.mute}>Dated {formatDate(inv.invoice_date)} · Due {formatDate(inv.due_date)}</Text>
              </View>
              <View style={s.tableHead}>
                <Text style={[s.label, s.colDesc, { marginBottom: 0 }]}>Description</Text>
                <Text style={[s.label, s.colUnits, { marginBottom: 0 }]}>Units</Text>
                <Text style={[s.label, s.colRate, { marginBottom: 0 }]}>Rate</Text>
                <Text style={[s.label, s.colTotal, { marginBottom: 0 }]}>Total</Text>
              </View>
              {inv.lines.map((l, i) => (
                <View key={i} style={s.row}>
                  <Text style={s.colDesc}>{l.description}</Text>
                  <Text style={s.colUnits}>{l.quantity}</Text>
                  <Text style={s.colRate}>{formatCents(l.unit_price_cents)}</Text>
                  <Text style={[s.colTotal, s.strong]}>{formatCents(l.amount_cents)}</Text>
                </View>
              ))}
              <View style={{ alignItems: "flex-end", paddingTop: 5 }}>
                <Text>Invoice total: {formatCents(inv.total_cents)}</Text>
                {inv.receivedCents > 0 && <Text>Received: {formatCents(inv.receivedCents)}</Text>}
                <Text style={s.strong}>Still open: {formatCents(inv.openCents)}</Text>
              </View>
            </View>
          ))}

          <View style={s.total} wrap={false}>
            <View style={s.totalBar} />
            <View style={{ flex: 1, flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 10, paddingHorizontal: 18 }}>
              <View>
                <Text style={{ fontFamily: "Rethink", fontWeight: 800, fontSize: 14, color: "#FFFFFF", lineHeight: 1.2 }}>Total Account Balance</Text>
                <Text style={{ color: "#AEB6C2", fontSize: 8, marginTop: 3 }}>Everything still open across the invoices above, as of {formatDate(doc.date)}.</Text>
              </View>
              <Text style={{ fontFamily: "Rethink", fontWeight: 800, fontSize: 26, color: "#FFFFFF", lineHeight: 1.1 }}>{formatCents(total)}</Text>
            </View>
          </View>
          <Text style={[s.mute, { marginTop: 9 }]}>Checks can be mailed to {doc.company.name}, {doc.company.remittanceAddress}. Please write the invoice number on the check.</Text>
          {doc.company.notice ? <Text style={{ marginTop: 6, fontFamily: "Rethink", fontWeight: 800, fontSize: 8.2, color: MIDNIGHT }}>{doc.company.notice}</Text> : null}
        </View>
      </Page>
    </Document>
  );
}
