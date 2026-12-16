import type { DealFlow, Invoice, LineItem } from "./api";

export type OpenBill = { invoice: Invoice; paid: number; due: number };

// Use cents per invoice. A deposit may already be included in the receipt.
// A bank allocation supersedes both, even on an invoice marked paid.
export function buyerBalances(invoices: (Invoice & { archived?: boolean })[], flows: DealFlow[],
  links: { deal_flow_id: string; buyer_paired: number }[]) {
  const paired = new Map(links.map(r => [r.deal_flow_id, r.buyer_paired]));
  const byInvoice = new Map<string, DealFlow>();
  for (const f of flows) {
    const prev = byInvoice.get(f.invoice_id);
    if (!prev || f.id < prev.id) byInvoice.set(f.invoice_id, f);
  }
  const bills: OpenBill[] = [];
  let cents = 0;
  for (const invoice of invoices) {
    const f = byInvoice.get(invoice.id);
    if (invoice.archived || invoice.voided || invoice.is_complete || f?.stage === "complete"
        || !["sent", "overdue", "deposit_pending", "paid"].includes(invoice.status)) continue;
    const linked = paired.get(f?.id || invoice.deal_flow_id || "") || 0;
    const received = linked > 0 ? linked : Math.max(f?.payment_received_amount || 0, f?.deposit_amount || 0);
    const paid = Math.round(received * 100);
    if (paid === 0 && invoice.status === "paid") continue;
    const due = Math.round(invoice.total * 100) - paid;
    if (due <= 0) continue;
    cents += due;
    bills.push({ invoice, paid: paid / 100, due: due / 100 });
  }
  bills.sort((a,b) => a.invoice.due_date.localeCompare(b.invoice.due_date));
  return { bills, total: cents / 100 };
}

export function quickUpdate(invoice: Invoice, lines: LineItem[], data: FormData) {
  const due_date = String(data.get("due") || "");
  if (!due_date || !lines.length) throw new Error("A due date and line items are required.");
  const line_items = lines.map((line, i) => {
    const description = String(data.get("desc"+i) || "").trim();
    const qty = Number(data.get("qty"+i));
    const rate = Number(data.get("rate"+i));
    if (!description || !data.get("rate"+i) || !(qty > 0) || !Number.isFinite(qty * rate))
      throw new Error("Check the description, quantity and rate on line " + (i+1));
    const amount = qty === line.qty && rate === line.rate ? line.amount : Math.round(qty * rate * 100) / 100;
    return { ...line, description, qty, rate, amount };
  });
  const tax_rate = invoice.subtotal > 0 ? invoice.tax / invoice.subtotal : 0;
  return { due_date, line_items, tax_rate, notes: String(data.get("notes") || "") };
}

export async function balancePdf(lib: typeof import("pdf-lib"), company: string, client: string,
  statement: ReturnType<typeof buyerBalances>, date: string) {
  const { PDFDocument, StandardFonts, rgb } = lib;
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(.09,.09,.09), muted = rgb(.37,.37,.37);
  const money = (n: number) => n.toLocaleString("en-US", {style:"currency", currency:"USD"});
  const rows = statement.bills;
  const pages = Math.ceil(rows.length / 21);
  for (let index=0; index<pages; index++) {
    const page = pdf.addPage([612,792]);
    function label(value: string, x: number, y: number, size=10, strong=false, right=false, width=500) {
      const font = strong ? bold : regular;
      const text = value.replace(/[\r\n\t]/g," ");
      const scale = Math.min(1, width / font.widthOfTextAtSize(text,size));
      page.drawText(text, { x: right ? x-font.widthOfTextAtSize(text,size*scale) : x, y,
        size:size*scale, font, color:strong ? ink : muted });
    }
    const rule = (y: number) => page.drawLine({start:{x:36,y},end:{x:576,y},thickness:.6,color:rgb(.86,.86,.85)});
    label(company,36,747,13,true,false,355);
    label("As of " + date,576,747,10,false,true);
    rule(730);
    label("Outstanding invoices",36,689,23,true);
    label(client,36,663,13,false,false,320);
    label("Balance due",576,697,11,false,true);
    label(money(statement.total),576,664,22,true,true,190);
    const headers = ["Invoice","Issued","Due","Total","Paid","Balance"];
    const xs = [36,147,223,397,482,576];
    headers.forEach((v,i)=>label(v,xs[i],620,10,true,i>2));
    rule(610);
    rows.slice(index*21,index*21+21).forEach(({invoice:b,paid,due},j)=>{
      const y=590-j*24;
      [b.number,b.issue_date.slice(0,10),b.due_date.slice(0,10),money(b.total),money(paid),money(due)]
        .forEach((v,i)=>label(v,xs[i],y,10,i===5,i>2,[103,70,70,94,80,88][i]));
      rule(y-8);
    });
    label(rows.length + (rows.length === 1 ? " open invoice" : " open invoices"),36,42);
    label("Page "+(index+1)+" of "+pages,576,42,10,false,true);
  }
  return pdf.save();
}
